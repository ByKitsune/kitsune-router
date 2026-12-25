"use client";

import { useEffect, useRef, useState } from "react";

// Losing the connection can also mean the gateway stopped before replying.
// Never automatically repeat the command or present that as a confirmed stop.
export function useGatewayShutdown() {
  const [status, setStatus] = useState("idle");
  const active = useRef(null);
  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  async function request() {
    if (active.current) return false;
    const controller = new AbortController();
    active.current = controller;
    setStatus("pending");
    const timer = setTimeout(() => controller.abort(), 10000);
    let outcome = "unconfirmed";
    try {
      const response = await fetch("/api/version/shutdown", {
        method: "POST", redirect: "error", signal: controller.signal,
      });
      if (response.status === 401) outcome = "unauthorized";
      else if (response.ok && (await response.json())?.success === true) outcome = "accepted";
    } catch { /* The server may have stopped. Its state is unknown. */ }
    finally { clearTimeout(timer); }
    if (active.current !== controller) return false;
    active.current = null;
    setStatus(outcome);
    return outcome === "accepted";
  }

  return {
    request,
    reset() { if (!active.current) setStatus("idle"); },
    pending: status === "pending",
    accepted: status === "accepted",
    error: status === "unauthorized" ? "Sign in to request shutdown."
      : status === "unconfirmed" ? "Shutdown not confirmed. Check whether the gateway is still running before trying again." : "",
  };
}
