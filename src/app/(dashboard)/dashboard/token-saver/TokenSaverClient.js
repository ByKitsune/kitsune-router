"use client";

import "../profile/operations.css";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { Card, Button, Input, Modal, Toggle, ConfirmModal } from "@/shared/components";
import { getCurrentLocale, onLocaleChange } from "@/i18n/runtime";
import ComboSaverRules from "./ComboSaverRules";
import {
  WENYAN_LOCALES,
  CAVEMAN_LEVELS,
  PONYTAIL_LEVELS,
  TOKEN_SAVER_VERSIONS,
} from "../endpoint/endpointConstants";

// One live read per module. A superseded read must not change either the
// management controls or their error state when it eventually settles.
async function readModuleStatus(url, pending) {
  pending[url]?.abort();
  const controller = new AbortController();
  pending[url] = controller;
  let data = null;
  try {
    const response = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (response.ok) data = await response.json();
  } catch { /* A rejected status request has no usable state. */ }
  if (controller.signal.aborted) return undefined;
  delete pending[url];
  return data;
}

export default function TokenSaverClient() {
  const [rtkEnabled, setRtkEnabledState] = useState(true);
  const [comboRules, setComboRules] = useState(null);
  const [headroomEnabled, setHeadroomEnabled] = useState(false);
  const [headroomUrl, setHeadroomUrl] = useState("http://localhost:8787");
  const [headroomStatus, setHeadroomStatus] = useState({
    installed: false,
    running: false,
    python: null,
    loading: true,
  });
  const [showHeadroomInstallModal, setShowHeadroomInstallModal] =
    useState(false);
  const [headroomActionLoading, setHeadroomActionLoading] = useState(false);
  const [headroomActionError, setHeadroomActionError] = useState("");
  const statusRequests = useRef({});
  const [settingsError, setSettingsError] = useState("");
  const [pendingExtras, setPendingExtras] = useState([]);
  const [extrasActionLoading, setExtrasActionLoading] = useState(false);
  const [extrasActionError, setExtrasActionError] = useState("");
  const [removingExtra, setRemovingExtra] = useState(null);
  const [installLog, setInstallLog] = useState("");
  const [extrasConfirm, setExtrasConfirm] = useState(null);
  const [codeAware, setCodeAware] = useState(false);
  const [kompress, setKompress] = useState(true);
  const [restartingProxy, setRestartingProxy] = useState(false);
  const logPollRef = useRef(null);
  const [cavemanEnabled, setCavemanEnabled] = useState(false);
  const [cavemanLevel, setCavemanLevel] = useState("full");
  const [ponytailEnabled, setPonytailEnabled] = useState(false);
  const [ponytailLevel, setPonytailLevel] = useState("full");
  const [pxpipeEnabled, setPxpipeEnabled] = useState(false);
  const [pxpipeMinChars, setPxpipeMinChars] = useState(25000);
  const [pxpipeStatus, setPxpipeStatus] = useState({
    installed: false,
    installing: false,
    running: false,
    version: null,
    loading: true,
  });
  const [pxpipeHealth, setPxpipeHealth] = useState(null);
  const [showPxpipeModal, setShowPxpipeModal] = useState(false);
  const [pxpipeActionLoading, setPxpipeActionLoading] = useState(false);
  const [pxpipeActionError, setPxpipeActionError] = useState("");
  const [locale, setLocale] = useState("en");

  const patchSetting = useCallback(async (patch) => {
    setSettingsError("");
    try {
      const response = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (response.status === 403 && (patch.headroomUrl || patch.headroomEnabled)) {
        setSettingsError("Configure Headroom from the router host.");
        return false;
      }
      if (!response.ok) throw new Error();
      const saved = await response.json();
      if (Object.keys(patch).some(key => saved[key] !== patch[key])) throw new Error();
      return true;
    } catch {
      setSettingsError("Could not save token saver settings. Check your connection and try again.");
      return false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const nextLocale = getCurrentLocale();
    (async () => {
      if (!cancelled) setLocale(nextLocale);
    })();
    const unsubscribe = onLocaleChange(() => setLocale(getCurrentLocale()));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const isWenyanLocale = WENYAN_LOCALES.includes(locale);
  const visibleCavemanLevels = isWenyanLocale
    ? CAVEMAN_LEVELS
    : CAVEMAN_LEVELS.filter((lvl) => !lvl.wenyan);

  useEffect(() => {
    const current = CAVEMAN_LEVELS.find((lvl) => lvl.id === cavemanLevel);
    if (current?.wenyan && !isWenyanLocale) {
      let cancelled = false;
      (async () => {
        if (cancelled) return;
        setCavemanLevel("ultra");
        try {
          await fetch("/api/settings", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cavemanLevel: "ultra" }),
          });
        } catch (error) {
          console.log("Error updating setting:", error);
        }
      })();
      return () => { cancelled = true; };
    }
  }, [isWenyanLocale, cavemanLevel]);

  const handleRtkEnabled = async value => {
    if (await patchSetting({ rtkEnabled: value })) setRtkEnabledState(value);
  };

  const handleCavemanEnabled = async value => {
    if (await patchSetting({ cavemanEnabled: value })) setCavemanEnabled(value);
  };

  const handleHeadroomEnabled = async value => {
    const nextUrl = headroomUrl.trim() || "http://localhost:8787";
    if (await patchSetting(value ? { headroomEnabled: true, headroomUrl: nextUrl } : { headroomEnabled: false })) {
      setHeadroomUrl(nextUrl);
      setHeadroomEnabled(value);
    }
  };

  const handleHeadroomUrlBlur = async () => {
    const next = headroomUrl.trim() || "http://localhost:8787";
    if (await patchSetting({ headroomUrl: next })) {
      setHeadroomUrl(next);
      refreshHeadroomStatus();
    }
  };

  // Status includes version and extras. A second privileged /extras request
  // is expensive and not available to remote views.
  const loadHeadroomStatus = useCallback(() =>
    readModuleStatus("/api/headroom/status", statusRequests.current).then(data => {
      if (data === undefined) return;
      if (!data) {
        setHeadroomStatus(s => ({ ...s, loading: false, unavailable: true }));
        return;
      }
      setHeadroomStatus({ ...data, loading: false });
      setPendingExtras([]);
    }), []);

  const refreshHeadroomStatus = useCallback(() => {
    setHeadroomStatus(s => ({ ...s, loading: true }));
    return loadHeadroomStatus();
  }, [loadHeadroomStatus]);

  const handleHeadroomStart = useCallback(async () => {
    setHeadroomActionError("");
    setHeadroomActionLoading(true);
    try {
      const res = await fetch("/api/headroom/start", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to start proxy");
      await refreshHeadroomStatus();
    } catch (e) {
      setHeadroomActionError(e.message);
    } finally {
      setHeadroomActionLoading(false);
    }
  }, [refreshHeadroomStatus]);

  const handleHeadroomStop = useCallback(async () => {
    setHeadroomActionLoading(true);
    setHeadroomActionError("");
    try {
      const res = await fetch("/api/headroom/stop", { method: "POST" });
      if (!res.ok) throw new Error();
      await refreshHeadroomStatus();
    } catch {
      setHeadroomActionError("Could not stop the managed Headroom process.");
    } finally {
      setHeadroomActionLoading(false);
    }
  }, [refreshHeadroomStatus]);

  const togglePendingExtra = (extra) => {
    setPendingExtras((cur) =>
      cur.includes(extra) ? cur.filter((e) => e !== extra) : [...cur, extra]
    );
  };

  const stopLogPolling = useCallback(() => {
    const poll = logPollRef.current;
    if (!poll) return;
    logPollRef.current = null;
    clearTimeout(poll.timer);
    poll.controller.abort();
  }, []);

  // Never overlap requests when profile setup is slow. A late response from
  // a previous operation must not overwrite the next operation's log.
  const startLogPolling = useCallback(() => {
    stopLogPolling();
    setInstallLog("");
    const poll = { controller: new AbortController(), timer: null };
    logPollRef.current = poll;
    const tick = async () => {
      try {
        const r = await fetch("/api/headroom/extras?log=1", { cache: "no-store", signal: poll.controller.signal });
        if (r.status === 401 || r.status === 403) return;
        if (r.ok) {
          const data = await r.json();
          if (logPollRef.current === poll && typeof data.log === "string") setInstallLog(data.log);
        }
      } catch { /* The install result, not progress output, is authoritative. */ }
      if (logPollRef.current === poll) poll.timer = setTimeout(tick, 1500);
    };
    tick();
  }, [stopLogPolling]);

  useEffect(() => stopLogPolling, [stopLogPolling]);

  const installExtrasConfirmed = useCallback(async (extras) => {
    setExtrasActionLoading(true);
    setExtrasActionError("");
    startLogPolling();
    try {
      const res = await fetch("/api/headroom/extras", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ extras }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Install failed");
      await refreshHeadroomStatus();
    } catch (e) {
      setExtrasActionError(e.message);
    } finally {
      stopLogPolling();
      setExtrasActionLoading(false);
    }
  }, [refreshHeadroomStatus, startLogPolling, stopLogPolling]);

  const removeExtraConfirmed = useCallback(async (extra) => {
    setRemovingExtra(extra);
    setExtrasActionError("");
    startLogPolling();
    try {
      const res = await fetch("/api/headroom/extras", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ extras: [extra] }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Remove failed");
      await refreshHeadroomStatus();
    } catch (e) {
      setExtrasActionError(e.message);
    } finally {
      stopLogPolling();
      setRemovingExtra(null);
    }
  }, [refreshHeadroomStatus, startLogPolling, stopLogPolling]);

  const handleInstallExtras = useCallback(() => {
    if (pendingExtras.length === 0) return;
    // Warn about the heavy ~1GB torch download before installing [ml].
    if (pendingExtras.includes("ml")) {
      setExtrasConfirm({
        title: "Install [ml]",
        message: "The [ml] profile can require a large PyTorch download. Continue?",
        confirmText: "Install",
        variant: "primary",
        onConfirm: () => installExtrasConfirmed(pendingExtras),
      });
      return;
    }
    installExtrasConfirmed(pendingExtras);
  }, [pendingExtras, installExtrasConfirmed]);

  const handleRemoveExtra = useCallback((extra) => {
    setExtrasConfirm({
      title: `Remove [${extra}]`,
      message: "Switch to a managed profile without the selected extra? Restart Headroom to apply the change.",
      confirmText: "Remove",
      variant: "danger",
      onConfirm: () => removeExtraConfirmed(extra),
    });
  }, [removeExtraConfirmed]);

  // Toggle an extra's active state (persist setting), then restart the proxy so
  // the new --code-aware / --disable-kompress flags take effect.
  const toggleExtraActive = useCallback(async (extra, value) => {
    setExtrasActionError("");
    const key = extra === "code" ? "headroomCodeAware" : "headroomKompress";
    setRestartingProxy(true);
    try {
      if (!await patchSetting({ [key]: value })) return;
      if (extra === "code") setCodeAware(value);
      else setKompress(value);
      if (!headroomStatus.running || !headroomStatus.managed || !headroomStatus.localUrl) return;
      const res = await fetch("/api/headroom/restart", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Restart failed");
      await refreshHeadroomStatus();
    } catch (e) {
      setExtrasActionError(e.message);
    } finally {
      setRestartingProxy(false);
    }
  }, [headroomStatus, refreshHeadroomStatus, patchSetting]);

  const handleCavemanLevel = async level => {
    if (await patchSetting({ cavemanLevel: level })) setCavemanLevel(level);
  };

  const handlePonytailEnabled = async value => {
    if (await patchSetting({ ponytailEnabled: value })) setPonytailEnabled(value);
  };

  const handlePonytailLevel = async level => {
    if (await patchSetting({ ponytailLevel: level })) setPonytailLevel(level);
  };

  const loadPxpipeStatus = useCallback(() =>
    readModuleStatus("/api/pxpipe/status", statusRequests.current).then(data => {
      if (data === undefined) return;
      if (!data) {
        setPxpipeStatus(s => ({ ...s, loading: false, unavailable: true }));
        return;
      }
      setPxpipeStatus({ ...data, loading: false });
      if (typeof data.enabled === "boolean") setPxpipeEnabled(data.enabled);
      if (typeof data.minChars === "number") setPxpipeMinChars(data.minChars);
    }), []);

  const refreshPxpipeStatus = useCallback(() => {
    setPxpipeStatus(s => ({ ...s, loading: true }));
    return loadPxpipeStatus();
  }, [loadPxpipeStatus]);

  const runPxpipeHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/pxpipe/health", { method: "POST" });
      setPxpipeHealth(await res.json());
    } catch (e) {
      setPxpipeHealth({ healthy: false, checks: [], error: e.message });
    }
  }, []);

  const pxpipeAction = useCallback(
    async (endpoint) => {
      setPxpipeActionError("");
      setPxpipeActionLoading(true);
      try {
        const res = await fetch(`/api/pxpipe/${endpoint}`, { method: "POST" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `PXPIPE ${endpoint} failed`);
        if (endpoint === "stop") {
          setPxpipeHealth(null);
          setPxpipeEnabled(false);
        } else if (data.health) setPxpipeHealth(data.health);
        else await runPxpipeHealth();
        await refreshPxpipeStatus();
      } catch (e) {
        setPxpipeActionError(e.message);
      } finally {
        setPxpipeActionLoading(false);
      }
    },
    [refreshPxpipeStatus, runPxpipeHealth]
  );

  const handlePxpipeEnabled = async value => {
    if (await patchSetting({ pxpipeEnabled: value })) setPxpipeEnabled(value);
  };

  const handlePxpipeMinCharsBlur = async () => {
    const next = Number(pxpipeMinChars);
    if (!Number.isSafeInteger(next) || next < 1) {
      setPxpipeActionError("Enter a positive whole number of characters.");
      return;
    }
    if (await patchSetting({ pxpipeMinChars: next })) {
      setPxpipeMinChars(next);
      setPxpipeActionError("");
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    const pending = statusRequests.current;
    const loadSettings = async () => {
      try {
        const res = await fetch("/api/settings", { cache: "no-store", signal: controller.signal });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!controller.signal.aborted) {
          setRtkEnabledState(data.rtkEnabled !== false);
          setComboRules(data.comboTokenSaverRules ?? []);
          setHeadroomEnabled(!!data.headroomEnabled);
          setHeadroomUrl(data.headroomUrl || "http://localhost:8787");
          setCodeAware(data.headroomCodeAware === true);
          setKompress(data.headroomKompress !== false);
          setCavemanEnabled(!!data.cavemanEnabled);
          setCavemanLevel(data.cavemanLevel || "full");
          setPonytailEnabled(!!data.ponytailEnabled);
          setPonytailLevel(data.ponytailLevel || "full");
          setPxpipeEnabled(!!data.pxpipeEnabled);
          if (typeof data.pxpipeMinChars === "number") setPxpipeMinChars(data.pxpipeMinChars);
        }
      } catch {
        if (!controller.signal.aborted) setSettingsError("Could not load token saver settings.");
      }
    };
    // Both status reads start in the loading state and are passive. Only
    // explicit management actions may load optional runtime modules.
    loadSettings();
    loadHeadroomStatus();
    loadPxpipeStatus();
    return () => {
      controller.abort();
      for (const request of Object.values(pending)) request.abort();
    };
  }, [loadHeadroomStatus, loadPxpipeStatus]);

  const headroomRunning = !!headroomStatus.running && !headroomStatus.unavailable;
  const headroomStatusLabel = headroomStatus.unavailable ? "Unavailable" : headroomStatus.loading
    ? "Checking…"
    : headroomRunning
      ? "Running"
      : headroomStatus.localUrl !== false && !headroomStatus.installed
        ? "Not installed"
        : headroomStatus.localUrl !== false
          ? "Stopped"
          : "External";
  const headroomLocalUrl = headroomStatus.localUrl !== false;
  const headroomCanManage = headroomStatus.canManage !== false && !headroomStatus.unavailable;
  const headroomCanStart = headroomCanManage && !!headroomStatus.canStart;
  const headroomManaged =
    headroomCanManage && headroomLocalUrl && !!headroomStatus.managed;
  const headroomUpdateAvailable = headroomStatus.managedProfile
    && typeof headroomStatus.version === "string"
    && TOKEN_SAVER_VERSIONS.headroom.localeCompare(headroomStatus.version, "en", { numeric: true }) > 0;

  const pxpipeHealthy = pxpipeHealth?.healthy === true;
  const pxpipeStatusLabel = pxpipeStatus.unavailable ? "Unavailable" : pxpipeStatus.loading
    ? "Checking…"
    : pxpipeStatus.installing
      ? "Installing…"
      : !pxpipeStatus.installed
        ? "Not installed"
        : pxpipeHealthy
          ? "Healthy"
          : pxpipeStatus.running
            ? "Running"
            : "Stopped";
  const pxpipeChipClass =
    pxpipeHealthy || pxpipeStatus.running
      ? "bg-success/15 text-success"
      : "bg-warning/15 text-warning";

  return (
    <div className="operations-page">
      <div className="operations-heading">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-primary">Request efficiency</p>
        <h2 className="text-2xl font-semibold tracking-[-0.045em] text-text-main sm:text-3xl">Less overhead. More context.</h2>
        <p className="max-w-2xl text-sm leading-6 text-text-muted">Tune compression and tool-output handling to fit the way your clients work.</p>
      </div>
      {settingsError && <p role="alert" className="text-sm text-error">{settingsError}</p>}
      <nav aria-label="Token Saver" className="operations-section-nav">
        <a href="#rtk"><span aria-hidden="true" className="material-symbols-outlined">bolt</span>Token Saver</a>
        <a href="#headroom"><span aria-hidden="true" className="material-symbols-outlined">compress</span>Headroom</a>
        <a href="#output-style"><span aria-hidden="true" className="material-symbols-outlined">short_text</span>Compress LLM output</a>
      </nav>
      <Card id="rtk" className="min-w-0 scroll-mt-6">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <span className="material-symbols-outlined text-primary">
              bolt
            </span>
            Token Saver
          </h2>
        </div>
        <div className="flex min-w-0 items-start justify-between gap-4 pt-2">
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              Compress tool output{" "}
              <a
                href="https://github.com/rtk-ai/rtk"
                target="_blank"
                rel="noreferrer"
                className="text-xs font-normal text-primary underline hover:opacity-80"
              >
                (RTK)
              </a>
            </p>
            <p className="text-sm text-text-muted">
              git/grep/ls/tree/logs + cargo/pytest/vitest/go/mypy → 60-90% fewer input tokens
            </p>
          </div>
          <Toggle
            aria-label="Compress tool output"
            checked={rtkEnabled}
            onChange={() => handleRtkEnabled(!rtkEnabled)}
          />
        </div>
      </Card>
      {comboRules && <ComboSaverRules initialRules={comboRules} />}
      <Card id="headroom" className="min-w-0 scroll-mt-6">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-3 flex-wrap">
              <p className="font-medium">
                Compress context{" "}
                <a
                  href="https://github.com/chopratejas/headroom"
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-normal text-primary underline hover:opacity-80"
                >
                  (Headroom)
                </a>
              </p>
              <span
                className={`text-xs px-2 py-0.5 rounded ${headroomRunning ? "bg-success/15 text-success" : "bg-warning/15 text-warning"}`}
              >
                {headroomStatusLabel}
              </span>
              <button
                type="button"
                onClick={() => setShowHeadroomInstallModal(true)}
                className="text-xs text-primary underline hover:opacity-80"
              >
                {headroomRunning ? "Manage" : "Setup"}
              </button>
            </div>
            <p className="text-sm text-text-muted mt-1">
              Compress prompts via /v1/compress before routing to the model
            </p>
          </div>
          <Toggle
            aria-label="Enable Headroom"
            checked={headroomEnabled}
            onChange={() => handleHeadroomEnabled(!headroomEnabled)}
          />
        </div>
        {headroomLocalUrl && headroomStatus.installed && !headroomStatus.unavailable && (
          <div className="mt-5 border-t border-border-subtle pt-5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs text-text-muted">
                Compression extras
                {headroomStatus.version ? ` · v${headroomStatus.version}` : ""}:
              </span>
              {["code", "ml"].map((extra) => {
                const installed = !!headroomStatus.extras?.[extra];
                const pending = pendingExtras.includes(extra);
                const extraTitle =
                  extra === "code"
                    ? "tree-sitter AST compression for code responses"
                    : "Kompress-v2 HF model for prose/agentic traces (~+1GB)";

                if (installed) {
                  const active = extra === "code" ? codeAware : kompress;
                  return (
                    <div
                      key={extra}
                      className="flex items-center gap-1.5 text-xs px-2 py-1 rounded border border-success/40 bg-success/5 text-text"
                      title={extraTitle}
                    >
                      <Toggle
                        size="sm"
                        aria-label={extra === "code" ? "Headroom code compression" : "Headroom prose compression"}
                        checked={active}
                        disabled={!headroomCanManage || restartingProxy || (headroomRunning && !headroomManaged)}
                        onChange={() => toggleExtraActive(extra, !active)}
                      />
                      <span className="font-medium">[{extra}]</span>
                      {headroomCanManage && headroomStatus.managedProfile && <button
                        type="button"
                        onClick={() => handleRemoveExtra(extra)}
                        disabled={removingExtra === extra}
                        className="ml-1 text-error underline hover:opacity-80 disabled:opacity-50"
                        title={`Remove [${extra}] from the managed profile`}
                      >
                        {removingExtra === extra ? "Updating…" : "Remove"}
                      </button>}
                    </div>
                  );
                }

                return headroomCanManage && headroomStatus.managedProfile && (
                  <label
                    key={extra}
                    className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded border cursor-pointer transition-colors ${
                      pending
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border text-text-muted hover:bg-surface-2"
                    }`}
                    title={extraTitle}
                  >
                    <input
                      type="checkbox"
                      className="w-3 h-3"
                      checked={pending}
                      onChange={() => togglePendingExtra(extra)}
                    />
                    <span className="font-medium">[{extra}]</span>
                    <span className="opacity-70">not installed</span>
                  </label>
                );
              })}
              {headroomCanManage && pendingExtras.length > 0 && (
                <button
                  onClick={handleInstallExtras}
                  disabled={extrasActionLoading}
                  className="text-xs px-2.5 py-1 rounded bg-primary text-white hover:opacity-90 disabled:opacity-50"
                >
                  {extrasActionLoading
                    ? "Installing…"
                    : `Install [proxy,${pendingExtras.join(",")}]`}
                </button>
              )}
            </div>
            {extrasActionError && (
              <p className="text-xs text-error mt-1">{extrasActionError}</p>
            )}
            {restartingProxy && (
              <p className="text-xs text-text-muted mt-1">Restarting proxy…</p>
            )}
            {(extrasActionLoading || removingExtra) && installLog && (
              <pre className="mt-2 max-h-32 overflow-auto rounded bg-surface-2 p-2 text-[10px] leading-tight text-text-muted whitespace-pre-wrap">
                {installLog}
              </pre>
            )}
            {headroomStatus.managedProfile && (
              <p className="text-xs text-text-muted mt-1">
                Restart Headroom to apply a profile change. The [code] extra adds AST compression, and [ml] adds Kompress-v2.
              </p>
            )}
          </div>
        )}
      </Card>
      <Card id="output-style" className="min-w-0 scroll-mt-6">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              Compress LLM output{" "}
              <a
                href="https://github.com/JuliusBrussee/caveman"
                target="_blank"
                rel="noreferrer"
                className="text-xs font-normal text-primary underline hover:opacity-80"
              >
                (Caveman)
              </a>
            </p>
            <p className="text-sm text-text-muted">
              Terse-style system prompt → ~65% fewer output tokens (up to 87%)
            </p>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-3">
            {cavemanEnabled && (
              <div className="flex flex-col items-end gap-1">
                <div className="flex max-w-full flex-wrap items-center gap-1.5">
                  {visibleCavemanLevels.map((lvl) => (
                    <button
                      key={lvl.id}
                      onClick={() => handleCavemanLevel(lvl.id)}
                      className={`px-3 py-1.5 rounded text-xs font-medium border transition-colors ${
                        cavemanLevel === lvl.id
                          ? "bg-primary text-white border-primary"
                          : "bg-transparent border-border text-text-muted hover:bg-surface-2"
                      }`}
                      title={lvl.desc}
                    >
                      {lvl.label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-primary">
                  {
                    CAVEMAN_LEVELS.find((lvl) => lvl.id === cavemanLevel)
                      ?.desc
                  }
                </p>
              </div>
            )}
            <Toggle
              aria-label="Enable Caveman"
              checked={cavemanEnabled}
              onChange={() => handleCavemanEnabled(!cavemanEnabled)}
            />
          </div>
        </div>
        <div className="flex items-center justify-between pt-4 mt-4 border-t border-border gap-4 flex-wrap">
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              Lazy senior dev{" "}
              <a
                href="https://github.com/DietrichGebert/ponytail"
                target="_blank"
                rel="noreferrer"
                className="text-xs font-normal text-primary underline hover:opacity-80"
              >
                (Ponytail)
              </a>
            </p>
            <p className="text-sm text-text-muted">
              Bias the model toward minimal code: YAGNI, reuse stdlib,
              deletion over addition
            </p>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-3">
            {ponytailEnabled && (
              <div className="flex flex-col items-end gap-1">
                <div className="flex max-w-full flex-wrap items-center gap-1.5">
                  {PONYTAIL_LEVELS.map((lvl) => (
                    <button
                      key={lvl.id}
                      onClick={() => handlePonytailLevel(lvl.id)}
                      className={`px-3 py-1.5 rounded text-xs font-medium border transition-colors ${
                        ponytailLevel === lvl.id
                          ? "bg-primary text-white border-primary"
                          : "bg-transparent border-border text-text-muted hover:bg-surface-2"
                      }`}
                      title={lvl.desc}
                    >
                      {lvl.label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-primary">
                  {
                    PONYTAIL_LEVELS.find((lvl) => lvl.id === ponytailLevel)
                      ?.desc
                  }
                </p>
              </div>
            )}
            <Toggle
              aria-label="Enable Ponytail"
              checked={ponytailEnabled}
              onChange={() => handlePonytailEnabled(!ponytailEnabled)}
            />
          </div>
        </div>
        <div className="flex items-center justify-between pt-4 mt-4 border-t border-border gap-4 flex-wrap">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-3 flex-wrap">
              <p className="font-medium">
                Compress prompts as images{" "}
                <a
                  href="https://github.com/teamchong/pxpipe"
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-normal text-primary underline hover:opacity-80"
                >
                  (PXPIPE)
                </a>
              </p>
              <span className={`text-xs px-2 py-0.5 rounded ${pxpipeChipClass}`}>
                {pxpipeStatusLabel}
              </span>
              <button
                type="button"
                aria-label={pxpipeStatus.installed ? "Manage PXPIPE" : "Setup PXPIPE"}
                onClick={() => setShowPxpipeModal(true)}
                className="text-xs text-primary underline hover:opacity-80"
              >
                {pxpipeStatus.installed ? "Manage" : "Setup"}
              </button>
              <Link
                href="/dashboard/pxpipe"
                className="text-xs text-primary underline hover:opacity-80"
              >
                Dashboard
              </Link>
            </div>
            <p className="text-sm text-text-muted mt-1">
              Transforms large textual context into optimized images before
              sending to the LLM. Ideal for huge prompts, tool outputs and long
              conversations.
            </p>
          </div>
          <Toggle
            aria-label="Enable PXPIPE"
            checked={pxpipeEnabled}
            disabled={pxpipeActionLoading || (!pxpipeEnabled && (!pxpipeStatus.installed || pxpipeStatus.unavailable))}
            onChange={() => handlePxpipeEnabled(!pxpipeEnabled)}
          />
        </div>
      </Card>

      <Modal
        isOpen={showHeadroomInstallModal}
        title={headroomRunning ? "Headroom" : "Setup Headroom"}
        onClose={() => setShowHeadroomInstallModal(false)}
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between text-sm">
            <span>Status</span>
            <span
              className={headroomRunning ? "text-success" : "text-warning"}
            >
              {headroomStatusLabel}
            </span>
          </div>
          {headroomCanManage && headroomRunning && headroomLocalUrl && (
            <a
              href="/api/headroom/proxy/dashboard"
              target="_blank"
              rel="noreferrer"
              className="w-full rounded border border-border px-4 py-2 text-center text-sm hover:bg-surface-2"
            >
              Open Headroom Dashboard
            </a>
          )}
          <div className="flex flex-col gap-1">
            <Input
              label="Proxy URL"
              disabled={headroomStatus.canManage === false}
              value={headroomUrl}
              onChange={(e) => setHeadroomUrl(e.target.value)}
              onBlur={handleHeadroomUrlBlur}
              placeholder="http://localhost:8787"
              className="font-mono text-sm"
            />
            <p className="text-xs text-text-muted">
              Use a local proxy for Start/Stop, or an external Docker sidecar
              like http://headroom:8787.
            </p>
          </div>
          {headroomStatus.canManage === false ? (
            <p className="text-sm text-text-muted">Manage Headroom on the router host. Installed extras are shown for reference.</p>
          ) : headroomManaged ? (
            <Button
              onClick={handleHeadroomStop}
              variant="ghost"
              fullWidth
              disabled={headroomActionLoading}
            >
              {headroomActionLoading ? "Stopping…" : "Stop Headroom"}
            </Button>
          ) : headroomRunning ? (
            <p className="text-sm text-success">
              Headroom proxy is reachable. You can enable the token saver.
            </p>
          ) : headroomCanStart ? (
            <Button
              onClick={handleHeadroomStart}
              fullWidth
              disabled={headroomActionLoading}
            >
              {headroomActionLoading ? "Starting…" : "Start Headroom"}
            </Button>
          ) : !headroomLocalUrl ? (
            <p className="text-sm text-warning">
              Start Headroom separately at the configured URL, then recheck.
            </p>
          ) : !headroomStatus.python && !headroomStatus.loading ? (
            <p className="text-sm text-warning">
              Local setup requires Python 3.11 or newer with venv support.
            </p>
          ) : null}
          {headroomCanManage && headroomLocalUrl && headroomStatus.python && (!headroomStatus.managedProfile || headroomUpdateAvailable) && (
            <Button onClick={() => installExtrasConfirmed([])} disabled={extrasActionLoading} fullWidth>
              {extrasActionLoading ? "Installing…" : headroomUpdateAvailable ? "Update Headroom" : "Install managed Headroom"}
            </Button>
          )}
          {extrasActionLoading && installLog && (
            <pre className="max-h-32 overflow-auto rounded bg-surface-2 p-2 text-xs whitespace-pre-wrap">
              {installLog}
            </pre>
          )}
          {extrasActionError && (
            <p className="text-sm text-warning">{extrasActionError}</p>
          )}
          {headroomActionError && (
            <p className="text-sm text-warning">{headroomActionError}</p>
          )}
          <div className="flex gap-2">
            <Button
              onClick={() => refreshHeadroomStatus()}
              variant="ghost"
              fullWidth
            >
              Recheck
            </Button>
            <Button
              onClick={() => setShowHeadroomInstallModal(false)}
              fullWidth
            >
              Done
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showPxpipeModal}
        title={pxpipeStatus.installed ? "PXPIPE" : "Setup PXPIPE"}
        onClose={() => setShowPxpipeModal(false)}
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-text-muted">
            Compress prompts using multimodal encoding. Runs in-process — no
            extra server or environment variables required.
          </p>
          <div className="flex items-center justify-between text-sm">
            <span>Status</span>
            <span className={pxpipeHealthy || pxpipeStatus.running ? "text-success" : "text-warning"}>
              {pxpipeStatusLabel}
              {pxpipeStatus.version ? ` · v${pxpipeStatus.version}` : ""}
            </span>
          </div>
          {pxpipeHealth?.checks?.length > 0 && (
            <div className="flex flex-col gap-1 rounded border border-border p-3">
              <p className="text-sm font-medium mb-1">Health check</p>
              {pxpipeHealth.checks.map((check) => (
                <div key={check.id} className="flex items-center justify-between text-xs">
                  <span className={check.ok ? "text-success" : "text-warning"}>
                    {check.ok ? "●" : "○"} {check.label}
                  </span>
                  {check.detail && (
                    <span className="text-text-muted font-mono truncate max-w-[50%]">{check.detail}</span>
                  )}
                </div>
              ))}
              {pxpipeHealth.error && (
                <p className="text-xs text-warning mt-1">{pxpipeHealth.error}</p>
              )}
            </div>
          )}
          {pxpipeStatus.unavailable ? (
            <p className="text-sm text-warning">PXPIPE status is unavailable. Recheck before making changes.</p>
          ) : !pxpipeStatus.installed ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-warning">PXPIPE is not installed.</p>
              <Button
                onClick={() => pxpipeAction("install")}
                fullWidth
                disabled={pxpipeActionLoading || pxpipeStatus.installing}
              >
                {pxpipeActionLoading || pxpipeStatus.installing ? "Installing…" : "Install"}
              </Button>
              <p className="text-xs text-text-muted">
                Installs the pinned <code className="font-mono">pxpipe-proxy</code> package with Bun in the private data directory. Prompt compression stays off until enabled.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {pxpipeStatus.running ? (
                <>
                  <Button onClick={() => pxpipeAction("restart")} variant="ghost" disabled={pxpipeActionLoading}>
                    Restart
                  </Button>
                  <Button onClick={() => pxpipeAction("stop")} variant="ghost" disabled={pxpipeActionLoading}>
                    Stop
                  </Button>
                </>
              ) : (
                <Button onClick={() => pxpipeAction("start")} disabled={pxpipeActionLoading}>
                  {pxpipeActionLoading ? "Starting…" : "Start"}
                </Button>
              )}
              <Button onClick={() => pxpipeAction("install")} variant="ghost" disabled={pxpipeActionLoading}>
                Repair
              </Button>
              <Link
                href="/dashboard/pxpipe#logs"
                className="col-span-2 rounded border border-border px-4 py-2 text-center text-sm hover:bg-surface-2"
              >
                Open Logs
              </Link>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <Input
              label="Minimum prompt size (chars)"
              type="number" min={1} step={1}
              value={String(pxpipeMinChars)}
              onChange={(e) => setPxpipeMinChars(e.target.value)}
              onBlur={handlePxpipeMinCharsBlur}
              placeholder="25000"
              className="font-mono text-sm"
            />
            <p className="text-xs text-text-muted">
              Requests smaller than this bypass PXPIPE and are sent as-is.
            </p>
          </div>
          {pxpipeActionError && (
            <p className="text-sm text-warning">{pxpipeActionError}</p>
          )}
          <div className="flex gap-2">
            <Button
              onClick={() => pxpipeStatus.running ? runPxpipeHealth().then(refreshPxpipeStatus) : refreshPxpipeStatus()}
              variant="ghost"
              fullWidth
            >
              Recheck
            </Button>
            <Button onClick={() => setShowPxpipeModal(false)} fullWidth>
              Done
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmModal
        isOpen={!!extrasConfirm}
        onClose={() => setExtrasConfirm(null)}
        onConfirm={() => {
          const fn = extrasConfirm?.onConfirm;
          setExtrasConfirm(null);
          fn?.();
        }}
        title={extrasConfirm?.title}
        message={extrasConfirm?.message}
        confirmText={extrasConfirm?.confirmText}
        variant={extrasConfirm?.variant}
      />
    </div>
  );
}
