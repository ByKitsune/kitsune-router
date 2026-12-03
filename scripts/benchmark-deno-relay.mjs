// Run from the repository root with Bun on PATH.
// deno run --unstable-no-legacy-abort --allow-run=bun --allow-net=127.0.0.1 scripts/benchmark-deno-relay.mjs
import assert from "node:assert/strict";

const { Deno } = globalThis;
const origin = "https://fixture.example";
const concurrency = 8;
const waves = 4;
const delayMs = 75;
const encoder = new TextEncoder();
const generated = await new Deno.Command("bun", { args: ["--eval", `
  import { managedRelaySource, prepareManagedRelay } from "./src/lib/network/managedRelayDeployment.js";
  const config = prepareManagedRelay("${origin}");
  console.log(JSON.stringify({source: managedRelaySource("deno", config), token: config.token}));
`], stdout: "piped" }).output();
assert.equal(generated.code, 0, "Bun could not generate the relay");
const { source, token } = JSON.parse(new TextDecoder().decode(generated.stdout));

const listen = { hostname: "127.0.0.1", port: 0, onListen() {} };
const serve = Deno.serve;
const fetchLoopback = globalThis.fetch;
const fixture = serve(listen, () => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(encoder.encode("data: first\n\n"));
    setTimeout(() => {
      controller.enqueue(encoder.encode("data: last\n\n"));
      controller.close();
    }, delayMs);
  },
}), { headers: { "content-type": "text/event-stream" } }));
const urlOf = (server) => `http://127.0.0.1:${server.addr.port}/`;
let relay;
const relayHeaders = {
  "x-kitsune-router-relay-token": token,
  "x-relay-target": origin,
  "x-relay-path": "/",
};

async function sample(url, headers) {
  const started = performance.now();
  const response = await fetchLoopback(url, { headers, signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  const decoder = new TextDecoder();
  let firstMs;
  let content = "";
  for await (const chunk of response.body) {
    content += decoder.decode(chunk, { stream: true });
    if (firstMs === undefined && content.includes("\n\n")) firstMs = performance.now() - started;
  }
  content += decoder.decode();
  assert.equal(content, "data: first\n\ndata: last\n\n");
  return { firstMs, eofMs: performance.now() - started };
}

function summary(rows, key) {
  const times = rows.map((row) => row[key]).sort((a, b) => a - b);
  const percentile = (q) => Number(times[Math.ceil(q * times.length) - 1].toFixed(2));
  return { p50: percentile(0.5), p95: percentile(0.95) };
}

try {
  // Keep the generated handler intact. Bind its server and outbound origin to loopback.
  Deno.serve = (handler) => (relay = serve(listen, handler));
  globalThis.fetch = (input, init) => {
    const target = new URL(input);
    assert.equal(target.origin, origin);
    return fetchLoopback(urlOf(fixture), init);
  };
  await import(`data:text/javascript,${encodeURIComponent(source)}`);
  Deno.serve = serve;
  for (const [route, server, headers] of [["direct", fixture, {}], ["relay", relay, relayHeaders]]) {
    const wave = () => Promise.allSettled(Array.from({ length: concurrency }, () => sample(urlOf(server), headers)));
    for (const result of await wave()) assert.equal(result.status, "fulfilled", result.reason?.message);
    const measured = [];
    for (let i = 0; i < waves; i++) measured.push(...await wave());
    const rows = measured.filter((result) => result.status === "fulfilled").map((result) => result.value);
    const errors = measured.length - rows.length;
    console.log(JSON.stringify({
      route, concurrency, waves, delayMs, completed: rows.length, errors,
      firstMs: rows.length ? summary(rows, "firstMs") : null,
      eofMs: rows.length ? summary(rows, "eofMs") : null,
    }));
    if (errors) {
      console.error(measured.find((result) => result.status === "rejected").reason);
      Deno.exitCode = 1;
    }
  }
} finally {
  Deno.serve = serve;
  globalThis.fetch = fetchLoopback;
  await Promise.all([relay?.shutdown(), fixture.shutdown()]);
}
