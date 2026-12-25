"use client";

import { useState } from "react";
import PropTypes from "prop-types";
import { Button, Input, Modal } from "@/shared/components";
import CompatibleNodeCheck from "@/shared/components/CompatibleNodeCheck";
import CompatibleApiOptions from "../components/CompatibleApiOptions";

export default function EditCompatibleNodeModal({ isOpen, node, onSave, onClose, isAnthropic }) {
  if (!node) return null;
  return (
    <Modal isOpen={isOpen} title={`Edit ${isAnthropic ? "Anthropic" : "OpenAI"} Compatible`} onClose={onClose}>
      {isOpen && <NodeDraft key={node.id} node={node} onSave={onSave} onClose={onClose} isAnthropic={isAnthropic} />}
    </Modal>
  );
}

function NodeDraft({ node, onSave, onClose, isAnthropic }) {
  // Bind the draft and its write precondition to the same opening snapshot.
  // A background list refresh must not bless old edits with a newer version.
  const [formData, setFormData] = useState(() => ({
    name: node.name || "",
    prefix: node.prefix || "",
    apiType: node.apiType || "chat",
    forceStream: node.forceStream === true,
    baseUrl: node.baseUrl || "",
    updatedAt: node.updatedAt,
  }));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);

  const handleSubmit = async () => {
    if (!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim()) return;
    setSaveError(null);
    setSaving(true);
    try {
      const payload = {
        name: formData.name,
        prefix: formData.prefix,
        baseUrl: formData.baseUrl,
        updatedAt: formData.updatedAt,
      };
      if (!isAnthropic) {
        payload.apiType = formData.apiType;
        payload.forceStream = formData.forceStream;
      }
      setSaveError(await onSave(payload));
    } finally {
      setSaving(false);
    }
  };

  return (
      <div className="flex flex-col gap-4">
        <Input
          label="Name"
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          placeholder={`${isAnthropic ? "Anthropic" : "OpenAI"} Compatible (Prod)`}
          hint="Required. A friendly label for this node."
        />
        <Input
          label="Prefix"
          value={formData.prefix}
          onChange={(e) => { setSaveError(null); setFormData({ ...formData, prefix: e.target.value }); }}
          placeholder={isAnthropic ? "ac-prod" : "oc-prod"}
          hint="Required. Used as the provider prefix for model IDs."
        />
        {!isAnthropic && (
          <CompatibleApiOptions
            apiType={formData.apiType}
            forceStream={formData.forceStream}
            onChange={(changes) => setFormData((prev) => ({ ...prev, ...changes }))}
            disabled={saving}
          />
        )}
        <Input
          label="Base URL"
          value={formData.baseUrl}
          onChange={(e) => setFormData({ ...formData, baseUrl: e.target.value })}
          placeholder={isAnthropic ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1"}
          hint={isAnthropic ? "Use the API base URL or the full /messages URL." : "Use the API base URL or the full URL for the selected API type."}
        />
        <CompatibleNodeCheck
          key={`${formData.apiType}:${formData.baseUrl}`}
          type={isAnthropic ? "anthropic-compatible" : "openai-compatible"}
          apiType={isAnthropic ? undefined : formData.apiType}
          baseUrl={formData.baseUrl}
          modelIdPlaceholder="e.g. my-model-id"
        />
        {saveError && <p role="alert" className="text-sm text-red-500">{saveError}</p>}
        <div className="flex gap-2">
          <Button onClick={handleSubmit} fullWidth disabled={!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim() || saving}>
            {saving ? "Saving..." : "Save"}
          </Button>
          <Button onClick={onClose} variant="ghost" fullWidth>
            Cancel
          </Button>
        </div>
      </div>
  );
}

NodeDraft.propTypes = {
  node: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    prefix: PropTypes.string,
    apiType: PropTypes.string,
    forceStream: PropTypes.bool,
    baseUrl: PropTypes.string,
    updatedAt: PropTypes.string,
  }),
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
  isAnthropic: PropTypes.bool,
};

EditCompatibleNodeModal.propTypes = {
  ...NodeDraft.propTypes,
  isOpen: PropTypes.bool.isRequired,
};
