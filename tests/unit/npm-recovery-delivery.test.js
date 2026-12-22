import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { finishRelease, stageRelease } from "../../scripts/recover-npm-release.mjs";

const repo = "ByKitsune/kitsune-router";
const api = "repos/" + repo;
const version = "1.2.3";
const tag = "v" + version;
const sha = "a".repeat(40);
const tgzName = `bykitsune-router-${version}-${sha}.tgz`;
const tgzUrl = `https://registry.npmjs.org/@bykitsune/router/-/router-${version}.tgz`;
const notes = "# Kitsune Router 1.2.3\n\nChanges for this release.\n";
const bytes = Buffer.from("original tarball bytes");
const sha256 = input => createHash("sha256").update(input).digest("hex");
const sha512 = input => "sha512-" + createHash("sha512").update(input).digest("base64");
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture({ draft = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kitsune-npm-recovery-"));
  dirs.push(dir);
  const files = [
    [tgzName, bytes],
    ["install.sh", Buffer.from("#!/bin/sh\necho ready\n")],
    ["docker-compose.yml", Buffer.from("services: {}\n")],
  ].map(([name, data]) => {
    const path = join(dir, name);
    writeFileSync(path, data);
    return { name, path, sha256: sha256(data), size: data.length };
  });
  const bundle = { tag, sha, version, files, notes };
  const state = {
    release: { id: 77, tag_name: tag, target_commitish: sha, name: "Kitsune Router " + tag,
      body: notes, draft, prerelease: false, assets: [] },
    githubLatest: "1.2.2",
    npmLatest: "1.2.2",
    assets: [], actions: [], requests: [],
  };
  const run = (cmd, args, options) => {
    if (cmd === "gh" && args[0] === "api") {
      const path = args.find(arg => arg.startsWith("repos/"));
      const method = args.includes("--method") ? args[args.indexOf("--method") + 1] : "GET";
      if (method !== "GET") {
        const body = JSON.parse(options.input);
        state.actions.push({ kind: method, path, body });
        if (method === "POST" && path === api + "/releases") {
          state.release = { id: 77, ...body, assets: [] };
        } else if (method === "PATCH" && path === api + "/releases/77") {
          Object.assign(state.release, body);
        } else {
          throw Error("Unexpected mutation " + path);
        }
        if (body.make_latest === "true") state.githubLatest = version;
        return JSON.stringify(state.release);
      }
      if (path === api + "/releases/latest") return JSON.stringify({ tag_name: "v" + state.githubLatest });
      if (path === api + "/releases?per_page=100") return JSON.stringify([state.release ? [state.release] : []]);
      if (path === api + "/releases/77/assets?per_page=100") return JSON.stringify([state.assets]);
      if (path === api + "/releases/77" || path === api + "/releases/tags/" + tag) return JSON.stringify(state.release);
    }
    if (cmd === "gh" && args.slice(0, 2).join(" ") === "release upload") {
      expect(args).not.toContain("--clobber");
      const path = args[3];
      const data = readFileSync(path);
      state.actions.push({ kind: "upload", name: basename(path) });
      if (state.assets.some(a => a.name === basename(path))) throw Error("duplicate asset");
      state.assets.push({
        id: state.assets.length + 1, name: basename(path), state: "uploaded",
        size: data.length, digest: "sha256:" + sha256(data),
      });
      return "";
    }
    throw Error("Unexpected command " + JSON.stringify([cmd, ...args]));
  };
  const metadata = {
    name: "@bykitsune/router", version, dist: { tarball: tgzUrl, integrity: sha512(bytes) },
  };
  function registry(responses = {}) {
    const metadataReplies = [...(responses.metadata || [metadata])];
    const tgzReplies = [...(responses.tgz || [bytes])];
    return async (url, options) => {
      const address = String(url);
      const endpoint = new URL(address);
      const pathname = decodeURIComponent(endpoint.pathname);
      if (options.method === "PUT") {
        expect(pathname).toBe("/-/package/@bykitsune/router/dist-tags/latest");
        expect(JSON.parse(options.body)).toBe(version);
        state.actions.push({ kind: "npm-latest" });
        state.npmLatest = version;
        return new Response("{}", { headers: { "content-type": "application/json" } });
      }
      if (pathname === "/@bykitsune/router") {
        return new Response(JSON.stringify({ name: "@bykitsune/router", "dist-tags": { latest: state.npmLatest } }), { headers: { "content-type": "application/json" } });
      }
      expect(options).toMatchObject({ redirect: "error", credentials: "omit" });
      expect(new Headers(options.headers).has("authorization")).toBe(false);
      expect(endpoint.origin).toBe("https://registry.npmjs.org");
      const isTgz = address === tgzUrl;
      if (!isTgz) expect(decodeURIComponent(endpoint.pathname)).toBe("/@bykitsune/router/" + version);
      const replies = isTgz ? tgzReplies : metadataReplies;
      const reply = replies.length > 1 ? replies.shift() : replies[0];
      state.requests.push(isTgz ? "tarball" : "metadata");
      if (reply instanceof Response) return reply;
      if (typeof reply === "number") return new Response(null, { status: reply });
      const data = isTgz ? reply : JSON.stringify(reply);
      return new Response(data, { headers: {
        "content-type": isTgz ? "application/octet-stream" : "application/json",
        "content-length": String(Buffer.byteLength(data)),
      } });
    };
  }
  return { state, bundle, metadata, run, registry };
}

describe("GitHub release recovery", () => {
  it("publishes the verified artifacts while npm metadata is still unavailable", async () => {
    const f = fixture();
    await stageRelease(f.bundle, f.run);
    expect(f.state.release.draft).toBe(false);
    expect(f.state.githubLatest).toBe("1.2.2");
    expect(f.state.assets.map(asset => asset.name).sort()).toEqual(f.bundle.files.map(file => file.name).sort());
    expect(f.state.release.body).toContain("Changes for this release.");
    expect(f.state.actions.filter(action => action.kind === "upload")).toHaveLength(3);
    const stagedActions = [...f.state.actions];
    await stageRelease(f.bundle, f.run);
    expect(f.state.actions).toEqual(stagedActions);
  });

  it("resumes a partial draft after an upload interruption and keeps the original asset", async () => {
    const f = fixture();
    f.state.release = null;
    const interrupted = (cmd, args, options) => {
      if (cmd === "gh" && args[1] === "upload" && basename(args[3]) === "install.sh") {
        throw Error("upload interrupted");
      }
      return f.run(cmd, args, options);
    };
    await expect(async () => stageRelease(f.bundle, interrupted)).rejects.toThrow("upload interrupted");
    expect(f.state.release.draft).toBe(true);
    expect(f.state.assets.map(asset => asset.name)).toEqual([tgzName]);
    await stageRelease(f.bundle, f.run);
    expect(f.state.release.draft).toBe(false);
    expect(f.state.assets).toHaveLength(3);
    expect(f.state.actions.filter(action => action.name === tgzName)).toHaveLength(1);
  });

  it("checks every existing asset before an upload or a promotion", async () => {
    const f = fixture();
    const conflict = f.bundle.files[2];
    f.state.assets.push({ id: 9, name: conflict.name, state: "uploaded", size: conflict.size, digest: "sha256:" + "0".repeat(64) });
    await expect(async () => stageRelease(f.bundle, f.run)).rejects.toThrow();
    expect(f.state.actions).toEqual([]);
    expect(f.state.release.draft).toBe(true);
  });
});

describe("npm release recovery", () => {
  it("waits for the exact public bytes before changing latest and finalizing release notes", async () => {
    const f = fixture();
    await stageRelease(f.bundle, f.run);
    f.state.actions = [];
    const wait = vi.fn(async () => {
      expect(f.state.actions).toEqual([]);
    });
    await finishRelease(f.bundle, {
      run: f.run, attempts: 5, wait,
      fetchImpl: f.registry({ metadata: [404, f.metadata], tgz: [404, bytes] }), token: "fixture-token",
    });
    expect(wait).toHaveBeenCalledTimes(2);
    expect(f.state.actions.filter(action => action.kind === "npm-latest")).toHaveLength(1);
    expect(f.state.npmLatest).toBe(version);
    expect(f.state.githubLatest).toBe(version);
    expect(f.state.release.body.trim()).toBe(notes.trim());
    f.state.actions = [];
    await finishRelease(f.bundle, { run: f.run, attempts: 1, wait, fetchImpl: f.registry(), token: "fixture-token" });
    expect(f.state.actions).toEqual([]);
  });

  it("restarts a partially read npm tarball after a socket reset before promoting latest", async () => {
    const f = fixture();
    await stageRelease(f.bundle, f.run);
    f.state.actions = [];
    let reads = 0;
    const reset = new TypeError("terminated", { cause: Object.assign(new Error("socket closed"), { code: "UND_ERR_SOCKET" }) });
    const interrupted = new Response(new ReadableStream({
      pull(controller) {
        if (reads++ === 0) controller.enqueue(bytes.subarray(0, 4));
        else controller.error(reset);
      },
    }));
    const wait = vi.fn(async () => {
      expect(f.state.actions).toEqual([]);
    });
    await finishRelease(f.bundle, {
      run: f.run, attempts: 2, wait, fetchImpl: f.registry({ tgz: [interrupted, bytes] }), token: "fixture-token",
    });
    expect(reads).toBe(2);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(f.state.requests).toEqual(["metadata", "tarball", "metadata", "tarball"]);
    expect(f.state.actions.filter(action => action.kind === "npm-latest")).toHaveLength(1);
    expect(f.state.actions.find(action => action.kind === "PATCH").body.make_latest).toBe("true");
  });

  it.each(["missing", "wrong metadata digest", "wrong tarball", "unexpected tarball host"])(
    "withholds all latest changes for %s", async outcome => {
      const f = fixture();
      await stageRelease(f.bundle, f.run);
      f.state.actions = [];
      let responses;
      if (outcome === "missing") responses = { metadata: [404] };
      if (outcome === "wrong metadata digest") responses = { metadata: [{ ...f.metadata, dist: { ...f.metadata.dist, integrity: sha512("wrong") } }] };
      if (outcome === "wrong tarball") responses = { tgz: [Buffer.alloc(bytes.length, 1)] };
      if (outcome === "unexpected tarball host") responses = { metadata: [{ ...f.metadata, dist: { ...f.metadata.dist, tarball: "https://other.invalid/pkg.tgz" } }] };
      const wait = vi.fn(async () => {});
      await expect(finishRelease(f.bundle, {
        run: f.run, attempts: 2, wait, fetchImpl: f.registry(responses),
      })).rejects.toThrow();
      expect(wait).toHaveBeenCalledTimes(outcome === "missing" ? 1 : 0);
      expect(f.state.actions).toEqual([]);
      expect(f.state.githubLatest).toBe("1.2.2");
      expect(f.state.npmLatest).toBe("1.2.2");
    }
  );

  it("preserves newer latest tags while finalizing the older confirmed version", async () => {
    const f = fixture();
    await stageRelease(f.bundle, f.run);
    f.state.githubLatest = f.state.npmLatest = "1.3.0";
    f.state.actions = [];
    await finishRelease(f.bundle, {
      run: f.run, attempts: 1, wait: async () => {}, fetchImpl: f.registry(),
    });
    expect(f.state.npmLatest).toBe("1.3.0");
    expect(f.state.githubLatest).toBe("1.3.0");
    expect(f.state.actions.some(action => action.kind === "npm-latest")).toBe(false);
    expect(f.state.actions.find(action => action.kind === "PATCH").body.make_latest).toBe("false");
  });
});

it("recovers through the reviewed workflow without a pack or a second npm publish", () => {
  const workflow = readFileSync(resolve(import.meta.dirname, "../../.github/workflows/npm-release-recovery.yml"), "utf8");
  expect(workflow).toContain("workflow_dispatch:");
  expect(workflow).toContain("scripts/recover-npm-release.mjs");
  const [staging, registry] = workflow.split(/^  registry:$/m);
  expect(staging).toContain("github.ref == 'refs/heads/master'");
  expect(staging).not.toContain("secrets.NPM_TOKEN");
  expect(registry).toContain("needs: github-release");
  expect(registry).toContain("secrets.NPM_TOKEN");
  expect(workflow).not.toMatch(/npm publish|cli:pack|id-token:\s*write|--clobber/);
});
