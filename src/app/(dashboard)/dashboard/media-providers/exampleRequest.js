"use client";

import { useCallback, useEffect, useRef } from "react";
import { isLiteralKey } from "@/lib/cliTools/keySyntax.js";

const joinArgs = " \\\n  ";
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;

// The printable command has no credential argument. Quoting protects the
// shell; --url and --globoff also keep curl from reinterpreting the endpoint.
function exampleCommand(url) {
  return [`curl --globoff --proto '=http,https' -X POST --url ${quote(url)}`, '-H "Authorization: Bearer YOUR_KEY"'];
}

export function jsonExampleCurl(url, body, { connectionId, stream, output } = {}) {
  const args = exampleCommand(url);
  args.push('-H "Content-Type: application/json"');
  if (connectionId) args.push(`-H ${quote(`x-connection-id: ${connectionId}`)}`);
  if (stream) args.push('-H "Accept: text/event-stream"');
  args.push(`--data-raw ${quote(JSON.stringify(body))}`);
  if (output) args.push(`--output ${quote(output)}`);
  return args.join(joinArgs);
}

export function transcriptionExampleCurl(url, filename, fields) {
  const args = exampleCommand(url);
  // curl parses its own filename list *after* shell expansion. Quote the
  // basename in that grammar too, including embedded commas and semicolons.
  const basename = filename && !/[\/\p{Cc}]/u.test(filename) && filename !== ".." && filename !== "." ? filename : "audio.mp3";
  const file = basename.replace(/[\\"]/g, "\\$&");
  args.push(`--form ${quote(`file=@"./${file}"`)}`);
  for (const [key, value] of Object.entries(fields)) args.push(`--form-string ${quote(`${key}=${value}`)}`);
  return args.join(joinArgs);
}

// Read a key only for an explicit Run. Never retain it in component state,
// form controls or example text. A tunnel changes the printed URL only.
export async function postMediaExample(path, { body, headers }, signal) {
  const local = { mode: "same-origin", redirect: "error", cache: "no-store", signal };
  const response = await fetch("/api/keys", local);
  if (!response.ok) throw new Error("Failed to fetch keys");
  // Do not let a parser or invalid-header exception quote private data in
  // the card's error message.
  const data = await response.json().catch(() => null);
  if (!Array.isArray(data?.keys)) throw new Error("Failed to fetch keys");
  const { keys } = data;
  const active = keys.find(row => row?.isActive === true && isLiteralKey(row.key) && /^[!-~]+$/.test(row.key));
  if (keys.length && !active) throw new Error("No active gateway API key for this test.");
  signal.throwIfAborted();
  return fetch(path, {
    ...local, method: "POST", body,
    headers: active ? { ...headers, Authorization: `Bearer ${active.key}` } : headers,
  });
}

export function useExampleRequest() {
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);
  return useCallback((path, init) => {
    request.current?.abort();
    request.current = new AbortController();
    return postMediaExample(path, init, request.current.signal);
  }, []);
}
