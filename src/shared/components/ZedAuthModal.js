"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Button, Modal, OAuthModal } from "@/shared/components";

// A detected local session and a browser callback must not race to write two
// credentials. Only start the browser attempt after detection/import finishes.
export default function ZedAuthModal({ isOpen, ...props }) {
  return isOpen ? <ZedSignIn {...props} /> : null;
}

function ZedSignIn({ providerInfo, onSuccess, onClose }) {
  const [phase, setPhase] = useState("detecting");
  const attempt = useRef(null);
  const onSuccessRef = useRef(onSuccess);
  useEffect(() => { onSuccessRef.current = onSuccess; });

  const importSession = useCallback(async flow => {
    const { signal } = flow.controller;
    if (flow.busy || signal.aborted) return;
    flow.busy = true;
    setPhase("importing");
    try {
      const res = await fetch("/api/oauth/zed/import", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(flow.session), signal,
      });
      const data = await res.json();
      if (signal.aborted) return;
      if (!res.ok || !data.success) return setPhase("retry");
      flow.session = null;
      setPhase("success");
      onSuccessRef.current?.();
    } catch {
      if (!signal.aborted) setPhase("retry");
    } finally {
      flow.busy = false;
    }
  }, []);

  useEffect(() => {
    const flow = { controller: new AbortController() };
    const { signal } = flow.controller;
    attempt.current = flow;
    queueMicrotask(async () => {
      if (signal.aborted) return;
      try {
        const res = await fetch("/api/oauth/zed/auto-import", {
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]), cache: "no-store",
        });
        const data = await res.json();
        if (signal.aborted) return;
        if (res.ok && data.found && data.accessToken && data.userId) {
          flow.session = {
            accessToken: data.accessToken, userId: String(data.userId),
            ...(data.systemId ? { systemId: data.systemId } : {}),
          };
          return importSession(flow);
        }
      } catch { /* Remote dashboards cannot access local IDE credentials. */ }
      if (!signal.aborted) setPhase("browser");
    });
    return () => {
      flow.controller.abort();
      flow.session = null;
      attempt.current = null;
    };
  }, [importSession]);
  const close = () => {
    attempt.current?.controller.abort();
    onClose();
  };
  if (phase === "browser") {
    return <OAuthModal isOpen provider="zed" providerInfo={providerInfo} onSuccess={onSuccess} onClose={close} />;
  }
  return (
    <Modal isOpen title={`Connect ${providerInfo?.name || "Zed"}`} onClose={close} size="lg">
      <div className="flex flex-col gap-4">
        {phase === "retry" ? (
          <>
            <p role="alert" className="text-sm text-text-muted">The Zed IDE session could not be imported. Retry or sign in with your browser.</p>
            <Button onClick={() => importSession(attempt.current)} fullWidth>Import from Zed IDE</Button>
            <Button variant="secondary" onClick={() => { attempt.current.session = null; setPhase("browser"); }} fullWidth>Sign in with browser</Button>
          </>
        ) : (
          <p role="status" className="text-sm text-text-muted">
            {phase === "success" ? "Connected successfully." : phase === "importing" ? "Importing session from Zed IDE…" : "Detecting Zed IDE session…"}
          </p>
        )}
      </div>
    </Modal>
  );
}

ZedSignIn.propTypes = {
  providerInfo: PropTypes.object,
  onSuccess: PropTypes.func,
  onClose: PropTypes.func.isRequired,
};
ZedAuthModal.propTypes = { isOpen: PropTypes.bool.isRequired, ...ZedSignIn.propTypes };
