"use client";

import { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Button, ConfirmModal } from "@/shared/components";

export default function DeleteProviderNode({ node, onDeleted }) {
  const [selected, setSelected] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);

  async function remove() {
    if (!selected || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    // Use the version that was visible when the operator opened the dialog,
    // even if another tab or an in-flight refresh replaced the current row.
    const version = selected.updatedAt ? `?updatedAt=${encodeURIComponent(selected.updatedAt)}` : "";
    let result;
    try {
      const response = await fetch(`/api/provider-nodes/${encodeURIComponent(selected.id)}${version}`, {
        method: "DELETE", signal: controller.signal, redirect: "error",
      });
      if (response.status === 409) result = "This provider changed. Reload before deleting.";
      else if (response.ok && (await response.json()).success === true) result = null;
    } catch {
      // A lost response is not evidence that the node was removed.
    } finally {
      request.current = null;
    }
    if (controller.signal.aborted) return;
    setPending(false);
    setSelected(null);
    if (result === null) onDeleted();
    else setError(result || "Could not confirm deletion. Reload the provider list.");
  }

  return (
    <div className="min-w-0">
      <Button size="sm" variant="secondary" icon="delete" className="w-full sm:w-auto" disabled={pending || !!error}
        onClick={() => setSelected(node)}>Delete</Button>
      {error && <p role="alert" className="mt-2 max-w-64 text-sm text-red-500">{error}</p>}
      <ConfirmModal isOpen={!!selected} loading={pending} onClose={() => { if (!pending) setSelected(null); }}
        title="Delete provider node" confirmText="Delete" variant="danger" onConfirm={remove}
        message={<><strong className="break-all" data-i18n-skip>{selected?.name}</strong><br />Delete this provider and all its connections?</>} />
    </div>
  );
}

DeleteProviderNode.propTypes = {
  node: PropTypes.shape({ id: PropTypes.string.isRequired, updatedAt: PropTypes.string, name: PropTypes.string }).isRequired,
  onDeleted: PropTypes.func.isRequired,
};
