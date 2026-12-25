"use client";

import { useState } from "react";
import PropTypes from "prop-types";
import { Modal, Input, Button } from "@/shared/components";
import CompatibleNodeCheck from "./CompatibleNodeCheck";

export default function AddCustomEmbeddingModal({ isOpen, onClose, onCreated, onSaved, node }) {
  return (
    <Modal isOpen={isOpen} title={node ? "Edit Custom Embedding" : "Add Custom Embedding"} onClose={onClose}>
      {isOpen && <EmbeddingDraft key={node?.id} node={node} onClose={onClose} onSaved={onSaved} onCreated={onCreated} />}
    </Modal>
  );
}

function EmbeddingDraft({ node, onClose, onCreated, onSaved }) {
  const [formData, setFormData] = useState(() => ({
    name: node?.name || "",
    prefix: node?.prefix || "",
    // Never replace a redacted or malformed saved endpoint with a publisher.
    baseUrl: node ? node.baseUrl || "" : "https://api.openai.com/v1",
    updatedAt: node?.updatedAt,
  }));
  const [submitting, setSubmitting] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const complete = formData.name.trim() && formData.prefix.trim() && formData.baseUrl.trim();
  const edit = key => event => {
    setSaveError(null);
    setFormData({ ...formData, [key]: event.target.value });
  };

  const handleSubmit = async () => {
    if (!complete || submitting) return;
    setSubmitting(true);
    setSaveError(null);
    try {
      const url = node ? `/api/provider-nodes/${encodeURIComponent(node.id)}` : "/api/provider-nodes";
      const res = await fetch(url, {
        method: node ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...formData, type: "custom-embedding" }),
      });
      const data = await res.json();
      if (!res.ok) setSaveError(data.error || "Failed to save");
      else if (node) onSaved?.(data.node);
      else onCreated?.(data.node);
    } catch {
      setSaveError("Network error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <Input
        label="Name"
        value={formData.name}
        onChange={edit("name")}
        placeholder="Voyage AI"
        hint="Required. A friendly label for this embedding provider."
      />
      <Input
        label="Prefix"
        value={formData.prefix}
        onChange={edit("prefix")}
        placeholder="voyage"
        hint="Required. Used as the provider prefix for model IDs (e.g. voyage/voyage-3)."
      />
      <Input
        label="Base URL"
        value={formData.baseUrl}
        onChange={edit("baseUrl")}
        placeholder="https://api.voyageai.com/v1"
        hint="Use the API base URL or the full /embeddings URL."
      />
      <CompatibleNodeCheck
        key={formData.baseUrl}
        type="custom-embedding"
        baseUrl={formData.baseUrl}
        modelIdPlaceholder="e.g. voyage-3, embed-english-v3.0, text-embedding-3-small"
      />
      {saveError && <p role="alert" className="text-sm text-red-500">{saveError}</p>}
      <div className="flex gap-2">
        <Button onClick={handleSubmit} fullWidth disabled={!complete || submitting}>
          {submitting ? (node ? "Saving..." : "Creating...") : (node ? "Save" : "Create")}
        </Button>
        <Button onClick={onClose} variant="ghost" fullWidth>Cancel</Button>
      </div>
    </div>
  );
}

EmbeddingDraft.propTypes = {
  onClose: PropTypes.func.isRequired,
  onCreated: PropTypes.func,
  onSaved: PropTypes.func,
  node: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    prefix: PropTypes.string,
    baseUrl: PropTypes.string,
    updatedAt: PropTypes.string,
  }),
};

AddCustomEmbeddingModal.propTypes = {
  ...EmbeddingDraft.propTypes,
  isOpen: PropTypes.bool.isRequired,
};
