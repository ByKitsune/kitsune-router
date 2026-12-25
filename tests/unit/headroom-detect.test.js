import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("child_process", () => ({ execFile }));
vi.mock("@/lib/dataDir.mjs", () => ({ DATA_DIR: "/kitsune-headroom-detect-test" }));

import { findHeadroomPython, getHeadroomStatus, getInstalledHeadroomExtras, isLoopbackHeadroomUrl, probeProxyRunning } from "../../src/lib/headroom/detect.js";
import { parseHeadroomUrl } from "../../open-sse/rtk/headroomUrl.js";
import { compressWithHeadroom } from "../../open-sse/rtk/headroom.js";

const packages = ["Headroom.AI", "tree_sitter", "tree-sitter-language-pack", "transformers", "huggingface_hub"];
const pipList = names => JSON.stringify(names.map(name => ({ name, version: "0.45.0" })));
let directory, server;
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "kitsune headroom detection "));
  execFile.mockReset().mockImplementation((_py, _args, _options, done) => done(new Error("not installed")));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  if (server) {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    server = null;
  }
  rmSync(directory, { recursive: true, force: true });
});

async function serve(handler) {
  server = createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

describe("Headroom installation discovery", () => {
  it("normalizes PEP 503 distribution names and requires all extra markers", async () => {
    execFile.mockImplementation((_file, _args, _options, done) => done(null, pipList(packages)));
    expect(await getInstalledHeadroomExtras("python3")).toEqual({
      installed: true, managedProfile: false, version: "0.45.0", extras: { code: true, ml: false },
    });
    execFile.mockImplementation((_file, _args, _options, done) => done(null, pipList([...packages, "torch"])));
    expect((await getInstalledHeadroomExtras("python3")).extras).toEqual({ code: true, ml: true });
  });

  it("uses the pipx CLI's adjacent Python, sharing concurrent detection without passing gateway secrets", async () => {
    vi.stubEnv("JWT_SECRET", "synthetic-dashboard-secret");
    vi.stubEnv("HEADROOM_PROXY_TOKEN", "synthetic-compressor-secret");
    const windows = process.platform === "win32";
    const bin = path.join(directory, "pipx venv", windows ? "Scripts" : "bin");
    const python = path.join(bin, windows ? "python.exe" : "python");
    const entry = path.join(bin, windows ? "headroom.exe" : "headroom");
    mkdirSync(bin, { recursive: true });
    writeFileSync(entry, "");
    const link = path.join(directory, "headroom");
    symlinkSync(entry, link);
    const pip = vi.fn();
    execFile.mockImplementation((file, args, options, done) => {
      if (file === "which" || file === "where") return done(null, `${link}\n`);
      if (file !== python) return done(new Error("wrong interpreter"));
      if (args[0] === "--version") return done(null, "Python 3.14.0");
      if (args.includes("list")) {
        pip(file, args, options);
        return done(null, pipList(packages));
      }
      done(new Error("unexpected command"));
    });
    const [status, extras, interpreter] = await Promise.all([
      getHeadroomStatus(null), getInstalledHeadroomExtras(), findHeadroomPython(),
    ]);
    expect(interpreter).toBe(python);
    expect(status).toMatchObject({ path: link, python, installed: true, version: "0.45.0", extras: { code: true, ml: false } });
    expect(extras).toMatchObject({ installed: true, managedProfile: false, version: "0.45.0", extras: status.extras });
    expect(pip).toHaveBeenCalledOnce();
    const [, args, options] = pip.mock.calls[0];
    expect(args).toContain("--no-index");
    expect(options.env).not.toHaveProperty("JWT_SECRET");
    expect(options.env).not.toHaveProperty("HEADROOM_PROXY_TOKEN");
    expect(options.maxBuffer).toBeGreaterThan(0);
    expect(options.timeout).toBeGreaterThan(0);
  });

  it("requires Python 3.11 or newer for a managed profile", async () => {
    execFile.mockImplementation((_py, args, _options, done) => {
      if (args[0] === "--version") return done(null, "Python 3.10.18");
      done(new Error("unexpected executable probe"));
    });
    expect(await findHeadroomPython({ preferHeadroom: false })).toBeNull();
  });
});

describe("Headroom status probes", () => {
  it("shares one pinned local probe and keeps caller cancellation and public-only trust separate", async () => {
    let respond;
    const received = new Promise(resolve => { respond = resolve; });
    const paths = [];
    const url = await serve((req, res) => { paths.push(req.url); respond(res); });
    const endpoint = `${url}/prefix/?secret=not-for-health`;
    const abort = new AbortController();
    const waiter = getHeadroomStatus(endpoint, { trustedLocal: true, signal: abort.signal });
    const remaining = getHeadroomStatus(endpoint, { trustedLocal: true });
    const response = await received;
    abort.abort(new Error("left the dashboard"));
    await expect(waiter).rejects.toThrow("left the dashboard");
    expect(await probeProxyRunning(endpoint)).toBe(false);
    response.end('{"status":"healthy","ready":true}');
    await expect(remaining).resolves.toMatchObject({ installed: false, running: true, localUrl: true, canStart: false });
    expect(paths).toEqual(["/prefix/health"]);
  });

  it("does not accept redirects, stale readiness, unrelated HTML, or oversized health bodies", async () => {
    const paths = [];
    const url = await serve((req, res) => {
      paths.push(req.url);
      if (req.url === "/redirect/health") res.writeHead(302, { location: "/health" });
      else if (req.url === "/large/health") return res.end(' '.repeat(70_000) + 'ok');
      else if (req.url === "/stale/health") return res.end('{"status":"healthy","ready":false}');
      else if (req.url === "/html/health") return res.end("<html>login</html>");
      res.end("ok");
    });
    for (const path of ["redirect", "large", "stale", "html"]) {
      expect(await probeProxyRunning(`${url}/${path}`, { trustedLocal: true })).toBe(false);
    }
    expect(paths).not.toContain("/health");
    expect(await probeProxyRunning(url, { trustedLocal: true })).toBe(true);
  });

  it.each(["file:///tmp/headroom", "http://user:pass@localhost:8787", "http://localhost:0", "http://0.0.0.0",
    "http://169.254.169.254", "http://[::ffff:a9fe:a9fe]", "http://metadata.google.internal", "http://localhost/#bad"])(
    "rejects unsafe target %s even under local policy", async url => {
      expect(parseHeadroomUrl(url)).toBeNull();
      expect(isLoopbackHeadroomUrl(url)).toBe(false);
      expect(await probeProxyRunning(url, { trustedLocal: true })).toBe(false);
    },
  );

  it("never sends a prompt to an untrusted local destination or follows a compression redirect", async () => {
    const paths = [];
    const url = await serve((req, res) => {
      paths.push(req.url);
      res.writeHead(307, { location: "/redirected" });
      res.end();
    });
    const body = { messages: [{ role: "assistant", content: "private context" }] };
    expect(await compressWithHeadroom(body, { enabled: true, url })).toBeNull();
    expect(paths).toEqual([]);
    expect(await compressWithHeadroom(body, { enabled: true, url, trustedLocal: true })).toBeNull();
    expect(paths).toEqual(["/v1/compress"]);
    expect(body.messages[0].content).toBe("private context");
  });

  it("distinguishes loopback from an external container", () => {
    expect(isLoopbackHeadroomUrl("http://localhost:8787")).toBe(true);
    expect(isLoopbackHeadroomUrl("http://[::1]:8787")).toBe(true);
    expect(isLoopbackHeadroomUrl("http://headroom:8787")).toBe(false);
  });
});
