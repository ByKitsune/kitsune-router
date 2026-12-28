"use client";

import withRuntimeI18nPage from "@/i18n/withRuntimeI18nPage";
import "../profile/operations.css";

import { useEffect, useRef, useState } from "react";
import { Card, Button } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { FORMATS } from "open-sse/translator/formats.js";
import dynamic from "next/dynamic";

const Editor = dynamic(async () => {
  // Explicit module workers keep Webpack from emitting Monaco's worker entry
  // as an unbundled asset. Only JSON/plaintext editors are used on this page.
  self.MonacoEnvironment = {
    getWorker(_moduleId, label) {
      if (label === "json") {
        return new Worker(new URL("monaco-editor/language/json/json.worker.js", import.meta.url), { type: "module" });
      }
      return new Worker(new URL("monaco-editor/editor/editor.worker.js", import.meta.url), { type: "module" });
    },
  };
  const [{ default: MonacoEditor, loader }, monaco] = await Promise.all([
    import("@monaco-editor/react"),
    import("monaco-editor/index.js"),
  ]);
  // Use the installed ESM release and its bundled module workers. The wrapper's
  // default loader otherwise downloads an older AMD release from a CDN.
  loader.config({ monaco });
  return MonacoEditor;
}, { ssr: false });

const OPTIONS = {
  minimap: { enabled: false }, fontSize: 12, scrollBeyondLastLine: false,
  wordWrap: "on", automaticLayout: true, links: false, wordBasedSuggestions: "off",
};
const STEPS = [
  { id: 1, label: "Client Request", file: "1_req_client.json", action: "Extract source" },
  { id: 2, label: "Source Body", file: "2_req_source.json", action: "To OpenAI" },
  { id: 3, label: "OpenAI Intermediate", file: "3_req_openai.json", action: "Build target" },
  { id: 4, label: "Target Request", file: "4_req_target.json", action: "Send" },
  { id: 5, label: "Provider Response", file: "5_res_provider.txt", action: "To OpenAI" },
  { id: 6, label: "OpenAI Response", file: "6_res_openai.txt", action: "To client" },
  { id: 7, label: "Client Response", file: "7_res_client.txt" },
].map(step => ({ ...step, options: { ...OPTIONS, ariaLabel: step.label } }));
const FORMATS_BY_NAME = {
  [FORMATS.OPENAI]: "OpenAI Chat",
  [FORMATS.OPENAI_RESPONSES]: "OpenAI Responses",
  [FORMATS.CLAUDE]: "Claude Messages",
  [FORMATS.GEMINI]: "Gemini",
};
const MAX_BYTES = 4 * 1024 * 1024;
const SIZE_ERROR = "Each stage and request must fit within 4 MiB.";
const JSON_ERROR = "Enter a valid JSON object.";
const RESPONSE_ERROR = "Use a complete, successful JSON or SSE response in the selected format.";

// Only these local messages may be displayed. Never echo a parser exception,
// upstream error body or failed diagnostic back into the dashboard.
class WorkbenchError extends Error {}
const fits = text => text.length <= MAX_BYTES && (text.length <= MAX_BYTES / 3 || new Blob([text]).size <= MAX_BYTES);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function parseObject(text) {
  let value;
  try { value = JSON.parse(text); } catch { throw new WorkbenchError(JSON_ERROR); }
  if (!record(value)) throw new WorkbenchError(JSON_ERROR);
  return value;
}

// Bound indentation before allocating it: even a small, deeply nested file
// can produce hundreds of megabytes of whitespace when pretty-printed.
function indentBudget(value, remaining, depth = 0) {
  if (!value || typeof value !== "object") return remaining;
  if (depth > 128) return -1;
  for (const key in value) {
    remaining = indentBudget(value[key], remaining - 2 * depth - 4, depth + 1);
    if (remaining < 0) return -1;
  }
  return remaining - 2 * depth - 1;
}

function displayJson(value, requireFormatting = false) {
  const compact = JSON.stringify(value);
  const bytes = compact.length < 64 * 1024 ? compact.length * 3 : new Blob([compact]).size;
  if (bytes > MAX_BYTES) throw new WorkbenchError(SIZE_ERROR);
  if (indentBudget(value, MAX_BYTES - bytes) >= 0) return JSON.stringify(value, null, 2);
  if (requireFormatting) throw new WorkbenchError(SIZE_ERROR);
  return compact;
}

async function readText(stream, signal) {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parts = [], blocks = [];
  let bytes = 0;
  const cancel = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw new WorkbenchError(SIZE_ERROR);
      parts.push(decoder.decode(value, { stream: true }));
      if (parts.length === 1024) { blocks.push(parts.join("")); parts.length = 0; }
    }
    signal.throwIfAborted();
    parts.push(decoder.decode());
    blocks.push(parts.join(""));
    return blocks.join("");
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

async function post(step, body, signal) {
  const send = step === 4;
  const payload = JSON.stringify(send ? body : { step, body });
  if (!fits(payload)) throw new WorkbenchError(SIZE_ERROR);
  const response = await fetch(send ? "/api/translator/send" : "/api/translator/translate", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: payload, signal, redirect: "error",
  });
  if (!response.ok) {
    response.body?.cancel().catch(() => {});
    if (response.status === 413) throw new WorkbenchError(SIZE_ERROR);
    if (response.status === 401 || response.status === 403) throw new WorkbenchError("Access denied. Check your session and provider policy.");
    if (send) throw new WorkbenchError("Send failed. Check provider activity and usage before sending again.");
    throw new WorkbenchError(step >= 5 ? RESPONSE_ERROR : "Check the request format, provider and model. Not all routes support previews.");
  }
  const text = await readText(response.body, signal);
  if (send) {
    if (!text.trim()) throw new WorkbenchError("The provider returned an empty response.");
    return text;
  }
  const data = JSON.parse(text);
  if (!data?.success || !record(data.result)) throw new WorkbenchError("The preview was not available.");
  return data.result;
}

async function advance(id, content, meta, format, signal) {
  if (id >= 5) {
    const result = await post(id, { text: content, format, model: meta?.model }, signal);
    return { text: result.text ?? displayJson(result.body) };
  }
  const envelope = parseObject(content);
  const body = Object.hasOwn(envelope, "body") ? envelope.body : envelope;
  if (!record(body)) throw new WorkbenchError(JSON_ERROR);
  if (id <= 2) {
    // Preserve an endpoint's dialect, not log URLs, query strings or headers.
    const endpoint = typeof envelope.endpoint === "string" && envelope.endpoint.match(/\/v1\/(?:messages|responses|chat\/completions)(?=[?#]|$)/)?.[0];
    const source = endpoint ? { endpoint, body } : body;
    const result = await post(id, source, signal);
    if (id === 1) return { text: displayJson(source), meta: result };
    const { provider, model } = result.meta;
    return { text: displayJson({ provider, model, body: result.body }), meta: result.meta };
  }
  // Old intermediate files contain just a Chat body. Resolve their model
  // only on this explicit action, never against the previous request's route.
  let model = envelope.model ?? body.model;
  let provider = envelope.provider;
  if (id === 3 && !provider && typeof model === "string") {
    ({ model, provider } = await post(1, body, signal));
  }
  if (typeof provider !== "string" || !provider.trim() || typeof model !== "string" || !model.trim() || (id === 4 && body === envelope)) {
    throw new WorkbenchError("Use a JSON envelope with provider, model and body.");
  }
  const payload = { provider, model, body };
  // Stage three receives a Chat pivot, not the original client shape. Carry
  // its dialect only while the explicit route still matches that request.
  if (id === 3 && meta?.provider === provider && meta.model === model) payload.sourceFormat = meta.sourceFormat;
  if (id === 4 && body.stream === undefined && envelope.stream !== undefined) {
    if (typeof envelope.stream !== "boolean") throw new WorkbenchError("Stream must be true or false.");
    payload.stream = envelope.stream;
  }
  const result = await post(id, payload, signal);
  return { text: id === 4 ? result : displayJson(result) };
}

function download(step, text) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: step.id <= 4 ? "application/json" : "text/plain;charset=utf-8" }));
  link.download = step.file;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
}

function TranslatorPage() {
  const [contents, setContents] = useState({});
  const [expanded, setExpanded] = useState(1);
  const [meta, setMeta] = useState(null);
  const [formats, setFormats] = useState({});
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const active = useRef(null);
  const editor = useRef(null);
  const { copy, copied } = useCopyToClipboard();

  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  function stop() {
    active.current?.abort();
    active.current = null;
    setBusy(null);
  }

  function put(id, text, nextMeta) {
    if (!fits(text)) throw new WorkbenchError(SIZE_ERROR);
    setContents(previous => {
      const next = { ...previous, [id]: text };
      for (let later = id + 1; later <= STEPS.length; later++) delete next[later];
      return next;
    });
    if (id <= 4) {
      setMeta(nextMeta ?? null);
      setFormats({ 5: nextMeta?.targetFormat, 6: nextMeta?.sourceFormat });
    }
  }

  function edit(id, text) {
    if (text === (contents[id] ?? "")) return;
    stop();
    try {
      put(id, text);
      setError(null);
    } catch {
      editor.current?.setValue(contents[id] ?? "");
      setError({ id, message: SIZE_ERROR });
    }
  }

  async function run(id, file) {
    if (file) stop();
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setError(null);
    setBusy({ id, file: !!file });
    try {
      if (file?.size > MAX_BYTES) throw new WorkbenchError(SIZE_ERROR);
      // A failed rerun must not leave the previous, apparently current result
      // available to Send. Failed imports, on the other hand, preserve drafts.
      if (!file) put(id, contents[id], id <= 2 ? null : meta);
      const result = file ? { text: await readText(file.stream(), controller.signal) }
        : await advance(id, contents[id], meta, formats[id], controller.signal);
      if (active.current !== controller) return;
      const destination = file ? id : id + 1;
      put(destination, result.text, file ? null : result.meta ?? meta);
      setExpanded(destination);
      document.getElementById(`translator-button-${destination}`)?.focus();
    } catch (cause) {
      if (active.current !== controller) return;
      const fallback = file ? "Could not read this file as UTF-8." : "The response could not be read completely. Check the connection.";
      setError({ id, message: cause instanceof WorkbenchError ? cause.message : fallback });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(null);
      }
    }
  }

  return (
    <div className="operations-page">
      <div className="operations-heading operations-heading-row">
        <div>
          <h1 className="text-2xl font-semibold text-text-main sm:text-3xl">Follow every transformation</h1>
          <p className="text-sm text-text-muted">Load a file or paste a request. Previews run on the router without provider credentials. Only Send contacts a provider.</p>
          <p className="mt-1 text-sm text-text-muted">Drafts stay in this tab. Editing or rerunning a stage clears later stages. Keep downloads private. Limit: 4 MiB per stage and request.</p>
        </div>
        {meta && (
          <div translate="no" className="flex min-w-0 max-w-full flex-col gap-1 break-all font-mono text-sm">
            <span className="text-text-main">{meta.provider}/{meta.model}</span>
            <span className="text-text-muted">{meta.sourceFormat} → {meta.targetFormat}</span>
          </div>
        )}
      </div>
      {STEPS.map(step => {
        const { id, label } = step;
        const open = expanded === id;
        const content = contents[id] ?? "";
        const chooseFormat = id === 5 || id === 6;
        const format = Object.hasOwn(FORMATS_BY_NAME, formats[id]) ? formats[id] : "";
        return (
          <Card key={id} padding="none" className="operations-stage min-w-0 overflow-hidden">
            <div className="space-y-3 p-4 sm:p-5">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <button type="button" id={`translator-button-${id}`} onClick={() => setExpanded(open ? null : id)} aria-expanded={open} aria-controls={`translator-stage-${id}`} className="flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-2 text-left">
                  <span aria-hidden="true" className="material-symbols-outlined text-[20px] text-text-muted">{open ? "expand_more" : "chevron_right"}</span>
                  <span className="operations-stage-number">{id}</span>
                  <span className="text-sm font-semibold text-text-main">{label}</span>
                  <span translate="no" className="break-all font-mono text-xs text-text-muted">{step.file}</span>
                  {content && <span aria-hidden="true" className="material-symbols-outlined text-[18px] text-primary">description</span>}
                </button>
                {busy?.id === id && <Button size="sm" icon="stop" variant="danger" onClick={() => {
                  stop();
                  if (id === 4 && !busy.file) setError({ id, message: "Stopped. The provider may still charge for accepted work." });
                }}>Stop</Button>}
              </div>
              <div id={`translator-stage-${id}`} hidden={!open} className="space-y-3">
                {open && (
                  <>
                    {id === 4 && <p className="text-sm text-text-muted">Only provider, model, body and stream mode are sent. The executor supplies the final URL, headers and credentials.</p>}
                    {chooseFormat && <p className="text-sm text-text-muted">Preview complete JSON or SSE responses. Only OpenAI Chat preserves multiple choices. Other formats can still be downloaded.</p>}
                    {chooseFormat && (
                      <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-text-main">
                        {id === 5 ? "Provider format" : "Client format"}
                        <select className="min-h-10 max-w-full rounded-lg border border-border bg-surface px-2" value={format} onChange={event => {
                          stop();
                          setError(null);
                          put(id, content);
                          setFormats({ ...formats, [id]: event.target.value });
                        }}>
                          <option value="">Select format</option>
                          {Object.entries(FORMATS_BY_NAME).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                        </select>
                      </label>
                    )}
                    <div data-i18n-skip translate="no" className="min-w-0 overflow-hidden rounded-lg border border-border-subtle">
                      <Editor height="min(400px, 52vh)" defaultLanguage={id <= 4 ? "json" : "plaintext"} value={content}
                        onMount={instance => { editor.current = instance; }} saveViewState={false}
                        onChange={value => edit(id, value ?? "")} theme="vs-dark" options={step.options} />
                    </div>
                    <div className="operations-toolbar">
                      <div className="flex flex-wrap gap-2">
                        <input hidden type="file" id={`translator-file-${id}`} aria-label={`Load ${label}`} accept=".json,.txt" onChange={event => {
                          const file = event.target.files?.[0];
                          event.target.value = "";
                          if (file) run(id, file);
                        }} />
                        <Button size="sm" variant="outline" icon="folder_open" loading={busy?.id === id && busy.file} onClick={() => document.getElementById(`translator-file-${id}`).click()}>Load</Button>
                        <Button size="sm" variant="outline" icon="download" disabled={!content} onClick={() => download(step, content)}>Download</Button>
                        <Button size="sm" variant="outline" icon="content_copy" disabled={!content} onClick={() => copy(content, id)}>{copied === id ? "Copied" : "Copy"}</Button>
                        {id <= 4 && <Button size="sm" variant="outline" icon="data_object" disabled={!content || !!busy} onClick={() => {
                          try {
                            setContents({ ...contents, [id]: displayJson(parseObject(content), true) });
                            setError(null);
                          } catch (cause) { setError({ id, message: cause instanceof WorkbenchError ? cause.message : JSON_ERROR }); }
                        }}>Format</Button>}
                      </div>
                      {step.action && (
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          {id === 4 && <span id="translator-charge" className="text-sm font-medium text-text-main">Send uses an active provider and may incur charges.</span>}
                          <Button size="sm" icon={id === 4 ? "send" : "arrow_forward"} aria-describedby={id === 4 ? "translator-charge" : undefined}
                            loading={busy?.id === id && !busy.file} disabled={!content || !!busy || (chooseFormat && !format)} onClick={() => run(id)}>{step.action}</Button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
              {error?.id === id && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error.message}</p>}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

export default withRuntimeI18nPage(TranslatorPage);
