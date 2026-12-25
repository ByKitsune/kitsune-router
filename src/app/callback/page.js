"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import withRuntimeI18nPage from "@/i18n/withRuntimeI18nPage";
import RuntimeI18nBoundary from "@/i18n/RuntimeI18nBoundary";

function CallbackContent() {
  const [status, setStatus] = useState("processing");
  const proof = useRef(null);

  useEffect(() => {
    // Read the original query exactly once. It must not survive in history,
    // localStorage, component render state, or a shared callback channel.
    const raw = proof.current ?? window.location.href;
    const url = new URL(raw);
    window.history.replaceState(null, "", url.pathname);
    try { localStorage.removeItem("oauth_callback"); } catch { /* Remove legacy receipts where storage is available. */ }
    const params = url.searchParams;
    const state = params.get("state");
    const credentials = ["code", "token", "error"].filter(key => params.has(key));
    const fields = [...params.keys()];
    if (credentials.length !== 1 || !params.get(credentials[0]) || url.hash || fields.length !== new Set(fields).size ||
        (state !== null && !/^[a-zA-Z0-9_-]{1,128}$/.test(state))) {
      const timer = setTimeout(() => setStatus("invalid"), 0);
      return () => clearTimeout(timer);
    }
    proof.current = raw;
    const data = { state, fullUrl: raw };
    const denied = params.has("error");
    const { origin } = url;
    let channel;
    let closeTimer;
    const manual = setTimeout(() => setStatus(denied ? "denied" : "manual"), 1000);
    const expire = setTimeout(() => {
      proof.current = null;
      channel?.close();
      setStatus("expired");
    }, 300000);
    const acknowledge = message => {
      if (message?.type !== "oauth_callback_received" || message.state !== state || !proof.current) return;
      proof.current = null;
      clearTimeout(manual);
      clearTimeout(expire);
      channel?.close();
      setStatus(denied ? "denied" : "received");
      closeTimer = setTimeout(() => window.close(), 1500);
    };
    const onMessage = event => {
      if (event.origin === origin && window.opener && event.source === window.opener) acknowledge(event.data);
    };
    window.addEventListener("message", onMessage);
    try {
      window.opener?.postMessage({ type: "oauth_callback", data }, origin);
    } catch { /* An isolated popup can still use the state-bound channel. */ }
    if (state && typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(`oauth_callback:${state}`);
        channel.onmessage = event => acknowledge(event.data);
        channel.postMessage(data);
      } catch { /* Keep explicit manual copy available. */ }
    }
    return () => {
      window.removeEventListener("message", onMessage);
      channel?.close();
      clearTimeout(manual);
      clearTimeout(expire);
      clearTimeout(closeTimer);
    };
  }, []);

  const copy = async () => {
    const value = proof.current;
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      if (proof.current === value) setStatus("copied");
    } catch {
      if (proof.current === value) setStatus("copy-failed");
    }
  };
  const canCopy = ["manual", "copied", "copy-failed"].includes(status);
  return (
    <div className="min-h-dvh flex items-center justify-center bg-bg text-text-main">
      <main className="text-center p-8 max-w-md" aria-live="polite">
        <Image src="/icons/logo.svg" width={56} height={56} alt="" className="mx-auto mb-4" />
        <p className="mb-6 text-sm font-semibold">Kitsune Router</p>
        {status === "processing" && <h1 className="text-xl font-semibold">Returning to the dashboard…</h1>}
        {status === "received" && (
          <>
            <h1 className="text-xl font-semibold mb-2">Callback received</h1>
            <p className="text-text-muted">Return to the dashboard to check the sign-in result. You can close this window.</p>
          </>
        )}
        {canCopy && (
          <>
            <h1 className="text-xl font-semibold mb-2">Return to your sign-in window</h1>
            <p className="text-text-muted mb-4">Copy the callback URL and paste it only into the Kitsune Router login you started. Do not share it.</p>
            <button type="button" onClick={copy} className="min-h-11 rounded-lg bg-primary px-4 font-medium text-[var(--color-on-primary)]">
              {status === "copied" ? "Copied" : "Copy callback URL"}
            </button>
            {status === "copy-failed" && <p role="alert" className="mt-3 text-sm text-text-muted">Allow clipboard access to copy the callback, then try again.</p>}
          </>
        )}
        {["invalid", "expired", "denied"].includes(status) && (
          <>
            <h1 className="text-xl font-semibold mb-2">{status === "denied" ? "Authorization declined" : "Invalid or expired callback"}</h1>
            <p className="text-text-muted">Return to the dashboard and start a new sign-in.</p>
          </>
        )}
      </main>
    </div>
  );
}

function CallbackPage() {
  return <RuntimeI18nBoundary><CallbackContent /></RuntimeI18nBoundary>;
}

export default withRuntimeI18nPage(CallbackPage);
