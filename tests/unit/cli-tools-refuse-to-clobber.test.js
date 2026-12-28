import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readConfigFile, writeConfigFiles } from "@/lib/cliTools/configFiles.js";
import { parseJsonConfig } from "@/lib/cliTools/jsonConfig.js";

let dir;

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kitsunerouter-clitools-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe("CLI configuration read/modify/write boundary", () => {
  it("rolls back every unaffected file and reports partial rollback when another editor replaced a published sibling", async () => {
    const names = ["key", "agent", "settings"].map(name => path.join(dir, name));
    for (const name of names) await fsp.writeFile(name, "original");
    const entries = await Promise.all(names.map(async name => [await readConfigFile(name), "new value"]));
    const rename = fsp.rename;
    const spy = vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      if (to === names[2]) {
        await fsp.writeFile(names[1], "external profile change");
        throw new Error("private command failed");
      }
      return rename(from, to);
    });
    try {
      await expect(writeConfigFiles(entries)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("rolled back") });
      expect(await Promise.all(names.map(name => fsp.readFile(name, "utf8")))).toEqual(["original", "external profile change", "original"]);
      expect((await fsp.readdir(dir)).sort()).toEqual(["agent", "key", "settings"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("distinguishes an absent config from one created during client selection", async () => {
    const file = path.join(dir, "auth.json");
    const initial = await readConfigFile(file);
    expect(parseJsonConfig(initial).config).toBeNull();
    await fsp.writeFile(file, '{"account":"new-owner"}');
    await expect(writeConfigFiles([[initial, '{"account":"old"}']])).rejects.toMatchObject({ status: 409 });
    expect(await fsp.readFile(file, "utf8")).toBe('{"account":"new-owner"}');
    expect(await fsp.readdir(dir)).toEqual(["auth.json"]);
  });

  it("returns the parsed contents when the file is valid", async () => {
    const file = path.join(dir, "auth.json");
    await fsp.writeFile(file, JSON.stringify({ tokens: { access: "keep-me" } }));

    expect(parseJsonConfig(await readConfigFile(file)).config).toEqual({
      tokens: { access: "keep-me" },
    });
  });

  it("throws instead of reporting an empty config when the file is malformed", async () => {
    const file = path.join(dir, "auth.json");
    await fsp.writeFile(file, '{"tokens": {"access": "keep-me"');

    const snapshot = await readConfigFile(file);
    expect(() => parseJsonConfig(snapshot)).toThrow(/auth\.json; refusing to overwrite it/);
    expect(() => parseJsonConfig(snapshot)).not.toThrow(/keep-me/);
    expect(fs.readFileSync(file, "utf-8")).toBe('{"tokens": {"access": "keep-me"');
  });

  it.each(["", "null", "[]", '{"a":1,"a":2}'])("rejects an ambiguous or invalid object without overwriting it (%j)", async text => {
    const file = path.join(dir, "profile.json");
    await fsp.writeFile(file, text);
    const snapshot = await readConfigFile(file);
    expect(() => parseJsonConfig(snapshot)).toThrow(/Invalid JSONC object/);
    expect(await fsp.readFile(file, "utf8")).toBe(text);
  });

  it("propagates a read failure that is not ENOENT", async () => {
    const asDirectory = path.join(dir, "auth.json");
    fs.mkdirSync(asDirectory);

    await expect(readConfigFile(asDirectory)).rejects.toMatchObject({ status: 409 });
  });

  it.each(["active profile", "alternate file"])("rejects a stale no-op Apply when the %s changes", async target => {
    const file = path.join(dir, "profile.json");
    await fsp.writeFile(file, '{"mode":"local"}', { mode: 0o600 });
    const active = await readConfigFile(file);
    const alternate = await readConfigFile(file + "c");
    const changed = target === "active profile" ? active.file : alternate.file;
    await fsp.writeFile(changed, '{"mode":"external"}');
    await expect(writeConfigFiles([[active, active.content], [alternate]])).rejects.toMatchObject({ status: 409 });
    expect(await fsp.readFile(changed, "utf8")).toBe('{"mode":"external"}');
  });
});
