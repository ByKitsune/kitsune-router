import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Database } from "bun:sqlite";
import { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

let dir, file, db, repo, close, commands, guard, driver, previous;
const secret = "private-test-value";
const provider = "openai-compatible-chat-example";
const model = "model-1";
const connectionId = "account";
const entry = (overrides = {}) => ({
  eventId: crypto.randomUUID(), timestamp: "2026-11-04T01:00:00.000Z", provider, model, connectionId,
  status: "ok", apiKey: secret, endpoint: "/v1/chat/completions?key=" + secret,
  tokens: { prompt_tokens: 3, cached_tokens: 1, completion_tokens: 2, extra: secret },
  latency: { ttft: 7.2, total: 8.9, other: secret }, ...overrides,
});
function register() {
  guard.installNativeProfiles([{ id: connectionId, provider, models: [model], service: "llm" }], [[provider, provider], ["lab", provider]]);
}
function install() {
  close = commands.installLedger(file, { models: ["lab/" + model] });
}
function edit(fn) {
  const handle = new Database(file);
  try { fn(handle); } finally { handle.close(); }
}
beforeEach(async () => {
  previous = globalThis._dbAdapter;
  delete globalThis._dbAdapter;
  vi.resetModules();
  dir = mkdtempSync(join(tmpdir(), "kitsune-ledger-"));
  file = join(dir, "ledger.sqlite");
  vi.stubEnv("DATA_DIR", join(dir, "ephemeral"));
  commands = await import("../../scripts/lib/db-commands.mjs");
  guard = await import("../../open-sse/services/nativeProfileGuard.js");
  repo = await import("@/lib/db/repos/usageRepo.js");
  driver = await import("@/lib/db/driver.js");
  db = await driver.getAdapter();
});
afterEach(async () => {
  close?.();
  close = null;
  await driver.closeDb();
  if (previous) globalThis._dbAdapter = previous;
  else delete globalThis._dbAdapter;
  vi.unstubAllEnvs();
  vi.resetModules();
  rmSync(dir, { recursive: true, force: true });
});

describe("isolated native usage ledger", () => {
  it("retains missing token dimensions, corrected charges and cache lifetimes across native ledger reopen", async () => {
    register();
    install();
    const partial = entry({ tokens: { total_tokens: 13, token_counts_partial: true, cost: 0, debug: secret } });
    await repo.enqueueRequestUsage(partial);
    close();
    install();
    await repo.enqueueRequestUsage(entry({ tokens: { prompt_tokens: 100, completion_tokens: 9, cached_tokens: 0,
      cache_write_tokens: 12, cache_write_30m_tokens: 2, cache_write_12h_tokens: 10, cost: 0.005 } }));
    await repo.enqueueRequestUsage(partial);
    close();
    commands.withSnapshot(file, handle => {
      const rows = handle.query("SELECT tokens, cost FROM usageHistory ORDER BY id").all();
      expect(rows).toHaveLength(2);
      expect(JSON.parse(rows[0].tokens)).toEqual({ total_tokens: 13, token_counts_partial: true, cost: 0 });
      expect(rows[0].cost).toBeNull();
      expect(JSON.parse(rows[1].tokens)).toMatchObject({ cache_write_tokens: 12, cache_write_30m_tokens: 2, cache_write_12h_tokens: 10, cost: 0.005 });
      const day = JSON.parse(handle.query("SELECT data FROM usageDaily").get().data);
      for (const group of [day, day.byProvider[provider], ...Object.values(day.byEndpoint)]) {
        expect(group).toMatchObject({ requests: 2, promptTokens: 100, completionTokens: 9, cost: null,
          tokenCoverage: { prompt: 1, completion: 1, cached: 1, total: 0, remainder: 13 } });
      }
    });
    expect(readFileSync(file).includes(secret)).toBe(false);
  });
  it("commits an overlapping burst without profile data and deduplicates across restart", async () => {
    register();
    install();
    const events = Array.from({ length: 80 }, () => entry());
    const receipts = await Promise.all([...events, events[0]].map(item => repo.enqueueRequestUsage(item)));
    expect(receipts.every(receipt => receipt.accepted && receipt.projected)).toBe(true);
    expect(receipts.at(-1).id).toBe(receipts[0].id);
    expect(db.get("SELECT count(*) AS n FROM usageHistory").n).toBe(0);
    expect(db.get("SELECT count(*) AS n FROM usageOutbox").n).toBe(0);
    close();
    install();
    const replay = await repo.saveRequestUsage(events[0]);
    expect(replay).toMatchObject({ projected: true, duplicate: true, id: receipts[0].id });
    close();
    const summary = await commands.databaseCommand("inspect", [file]);
    expect(summary.tables).toMatchObject({ usageHistory: 80, usageDaily: 1, usageOutbox: 0, apiKeys: 0, providerConnections: 0, settings: 0, requestDetails: 0 });
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    commands.withSnapshot(file, handle => {
      const row = handle.query("SELECT * FROM usageHistory ORDER BY id LIMIT 1").get();
      expect(row).toMatchObject({ connectionId, model, provider, apiKey: null, endpoint: "/v1/chat/completions",
        promptTokens: 3, completionTokens: 2, ttftMs: 7, totalMs: 9 });
      const day = JSON.parse(handle.query("SELECT data FROM usageDaily").get().data);
      expect(day).toMatchObject({ requests: 80, promptTokens: 240, completionTokens: 160, cachedTokens: 80 });
      expect(handle.query("SELECT value FROM _meta WHERE key='totalRequestsLifetime'").get().value).toBe("80");
    });
    expect(readFileSync(file).includes(secret)).toBe(false);
  });

  it("keeps measured file audio units and charges separate from text quotes and private provider data", async () => {
    register();
    install();
    await repo.enqueueRequestUsage(entry({ endpoint: "/v1/audio/transcriptions", tokens: {
      audio_pricing_unavailable: true, prompt_tokens: 12, completion_tokens: 0, total_tokens: 12, cost: 0,
      prompt_tokens_details: { audio_tokens: 9, text_tokens: 3, other: secret },
      audio_duration_seconds: 3.4, usage_seconds: 4, input: secret, characters: secret,
    } }));
    await repo.enqueueRequestUsage(entry({ endpoint: "/api/v1/audio/speech", tokens: {
      audio_pricing_unavailable: true, token_counts_missing: true, character_cost: 3.5, usage_characters: 12,
      usage_voice_count: 1, audio_duration_ms: 501, cost: 0.025, voice: secret,
    } }));
    close();
    commands.withSnapshot(file, handle => {
      const [transcript, speech] = handle.query("SELECT tokens, cost FROM usageHistory ORDER BY id").all();
      expect(transcript.cost).toBeNull();
      expect(JSON.parse(transcript.tokens)).toMatchObject({
        audio_pricing_unavailable: true, prompt_tokens: 12, completion_tokens: 0, cost: 0,
        prompt_tokens_details: { audio_tokens: 9, text_tokens: 3 }, audio_duration_seconds: 3.4, usage_seconds: 4,
      });
      expect(speech.cost).toBeNull();
      expect(JSON.parse(speech.tokens)).toEqual({
        audio_pricing_unavailable: true, token_counts_missing: true, character_cost: 3.5, usage_characters: 12,
        usage_voice_count: 1, audio_duration_ms: 501, cost: 0.025,
      });
    });
    expect(readFileSync(file).includes(secret)).toBe(false);
  });

  it("drops unknown identifiers, raw nested tokens, URLs, status strings and request metadata", async () => {
    register();
    install();
    const value = entry({ eventId: secret, provider: secret, model: secret, connectionId: secret, status: secret,
      endpoint: "https://server.invalid/" + secret, tokens: { token_counts_missing: true, nested: { other: secret } } });
    expect(await repo.saveRequestUsage(value)).toMatchObject({ projected: true, duplicate: false });
    expect(await repo.enqueueRequestUsage(value)).toMatchObject({ duplicate: true });
    close();
    commands.withSnapshot(file, handle => {
      expect(handle.query("SELECT * FROM usageHistory").get()).toMatchObject({
        provider: "unknown", model: "unlisted", status: "unknown", connectionId: null, cost: null, apiKey: null, endpoint: null,
      });
    });
    expect(readFileSync(file).includes(secret)).toBe(false);
  });

  it("refuses dashboard files and copied, populated or non-private ledgers without changing them", async () => {
    expect(() => install()).toThrow(/profile/i);
    register();
    install();
    close();
    const copy = join(dir, "copy.db");
    await commands.databaseCommand("copy-snapshot", [file, copy]);
    const before = readFileSync(copy);
    expect(() => commands.installLedger(copy)).toThrow(/ownership/);
    expect(readFileSync(copy).equals(before)).toBe(true);
    const hard = join(dir, "linked");
    linkSync(file, hard);
    expect(() => commands.installLedger(hard)).toThrow(/unlinked/);
    rmSync(hard);
    if (process.platform !== "win32") {
      symlinkSync(file, hard);
      expect(() => commands.installLedger(hard)).toThrow();
      chmodSync(file, 0o644);
      expect(() => install()).toThrow(/owner-only/);
      chmodSync(file, 0o600);
    }
    edit(handle => handle.query("INSERT INTO settings VALUES(1,?)").run(JSON.stringify({ token: secret })));
    const original = readFileSync(file);
    expect(() => install()).toThrow(/non-usage/);
    expect(readFileSync(file).equals(original)).toBe(true);
    edit(handle => handle.exec("PRAGMA application_id=0"));
    expect(() => install()).toThrow(/non-Rust/);
  });

  it("rolls back the entire receipt on failed daily aggregation without fallback to temporary storage", async () => {
    register();
    install();
    await repo.enqueueRequestUsage(entry());
    close();
    edit(handle => handle.exec("UPDATE _meta SET value='999' WHERE key LIKE 'nativeUsageDay:%'"));
    install();
    await expect(repo.enqueueRequestUsage(entry())).rejects.toThrow(/daily summary/i);
    close();
    expect((await commands.databaseCommand("inspect", [file])).tables.usageHistory).toBe(1);
    expect(db.get("SELECT count(*) AS n FROM usageOutbox").n).toBe(0);
    expect(db.get("SELECT count(*) AS n FROM usageHistory").n).toBe(0);
  });
});
